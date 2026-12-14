// Copyright 2026 The MathWorks, Inc.

import * as vscode from 'vscode'
import BaseService from '../services/BaseService'
import { Notifier } from '../commandwindow/MultiClientNotifier'
import { MVM, MatlabMVMConnectionState } from '../commandwindow/MVM'
import Notification from '../notifications/Notifications'
import { WorkspaceVariable, WorkspaceColumn, SavedState, ExtToWebview, WorkspaceRowMenuContext, OPEN_SELECTION_COMMAND } from './types'
import { WorkspaceVariableSummary } from '../variableviewer/types'
import TelemetryLogger from '../services/telemetry/TelemetryLogger'
import { WSB_MINIMUM_RELEASE, getUnsupportedHtml, getDisconnectedHtml, getWebviewHtml } from './templates'

// Default cap on how many variables the workspace browser will request
export const WSB_DEFAULT_MAX_VARIABLES = 500

// Debounce interval for coalescing rapid DataChanged events from the server
const DATA_THROTTLE_MS = 300

// Minimum interval between workspace browser backend refresh commands
const PRIME_THROTTLE_MS = 300

const MAX_VARS_SETTING_ID = 'MATLAB.maximumWorkspaceVariables'
const SORT_METHOD_SETTING_ID = 'MATLAB.workspaceSortMethod'
const MAX_VARS_BUTTON_TEXT = vscode.l10n.t({
    message: 'Change Maximum Variable Count',
    comment: 'Button label that opens the setting for how many workspace variables the Workspace panel displays.'
})

const WSB_STATE_KEY = 'wsb-state'

// Each Variable Viewer is its own webview, so opening many at once costs real memory. Above this many, the user is asked first
export const OPEN_WITHOUT_ASKING_LIMIT = 30

// A delete confirmation lists at most this many names before "and N more", so a long list stays readable
const DELETE_CONFIRMATION_NAME_LIMIT = 10

// Shown immediately on webview load before the server sends column metadata.
// Order must match the server's GetVisibleColumns response: Name, Value, Size, Class.
const DEFAULT_COLUMNS: WorkspaceColumn[] = [
    {
        name: 'Name',
        label: vscode.l10n.t({
            message: 'Name',
            comment: 'Workspace Browser column header for a MATLAB variable name.'
        }),
        sortable: true,
        resizable: true
    },
    {
        name: 'Value',
        label: vscode.l10n.t({
            message: 'Value',
            comment: 'Workspace Browser column header for a MATLAB variable value.'
        }),
        sortable: false,
        resizable: true
    },
    {
        name: 'Size',
        label: vscode.l10n.t({
            message: 'Size',
            comment: 'Workspace Browser column header for the dimensions of a MATLAB variable.'
        }),
        sortable: true,
        resizable: true
    },
    {
        name: 'Class',
        label: vscode.l10n.t({
            message: 'Class',
            comment: 'Workspace Browser column header for the MATLAB data type of a variable, such as double, string, or table.'
        }),
        sortable: true,
        resizable: true
    }
] as const;

export default class WorkspaceBrowserProvider extends BaseService implements vscode.WebviewViewProvider {
    private readonly workspaceRefreshedEmitter = new vscode.EventEmitter<WorkspaceVariableSummary[]>()
    readonly onWorkspaceRefreshed: vscode.Event<WorkspaceVariableSummary[]> = this.workspaceRefreshedEmitter.event

    private readonly variableRenamedEmitter = new vscode.EventEmitter<{ oldName: string, newName: string }>()
    readonly onVariableRenamed: vscode.Event<{ oldName: string, newName: string }> = this.variableRenamedEmitter.event

    private view: vscode.WebviewView | undefined
    private cachedRows: WorkspaceVariable[] | undefined
    private cachedColumns: WorkspaceColumn[] | undefined
    private savedState: SavedState | undefined
    private numRows: number = 0
    private numColumns: number = 0

    // Throttle state for coalescing rapid DataChanged events
    private dataRequestPending: boolean = false
    private dataRequestTimer: ReturnType<typeof setTimeout> | undefined

    // Prevents overlapping backend refresh commands
    private primePending: boolean = false
    private primeThrottleTimer: ReturnType<typeof setTimeout> | undefined

    // Maintains whether the connected MATLAB release requires a refresh after each idle transition
    private requiresPrime: boolean = false

    // Prevents duplicate max-variables warnings during a single connection session
    private maxVarsMessageShown: boolean = false

    constructor (
        private readonly extensionContext: vscode.ExtensionContext,
        private readonly notifier: Notifier,
        private readonly mvm: MVM,
        private readonly telemetryLogger: TelemetryLogger
    ) {
        super()

        // Restore persisted UI state (column widths, sort preferences)
        this.savedState = extensionContext.workspaceState.get<SavedState>(WSB_STATE_KEY)

        // Listen for workspace data from the MATLAB language server
        this.own(
            notifier.onNotification(Notification.WSBServerMessage, (msg: Record<string, unknown>) => {
                this.onServerMessage(msg)
            })
        )

        // React to MATLAB connection/disconnection events
        this.own(
            mvm.on(MVM.Events.stateChanged, (oldState: MatlabMVMConnectionState, newState: MatlabMVMConnectionState) => {
                this.onMatlabStateChanged(newState)
            })
        )

        // MATLAB releases R2023a/b lose workspace change tracking after certain commands.
        // Refresh the backend each time MATLAB becomes idle to keep updates flowing.
        this.own(
            mvm.on(MVM.Events.promptChange, (_state: string, isIdle: boolean) => {
                if (isIdle && this.requiresPrime) {
                    this.schedulePrime()
                }
            })
        )

        // Re-render icons when the VS Code theme changes
        this.own(
            vscode.window.onDidChangeActiveColorTheme(() => {
                this.postToWebview({ type: 'themeChanged' })
            })
        )

        // Re-send sorted/capped data when the user changes the max variables setting
        this.own(
            vscode.workspace.onDidChangeConfiguration((event: vscode.ConfigurationChangeEvent) => {
                if (event.affectsConfiguration(MAX_VARS_SETTING_ID)) {
                    this.maxVarsMessageShown = false
                    this.checkMaxVariablesWarning()
                    this.sendDataToWebview()
                }
                if (event.affectsConfiguration(SORT_METHOD_SETTING_ID)) {
                    this.sendDataToWebview()
                }
            })
        )

        // Register commands for the native VS Code context menu on the webview
        this.own(
            vscode.commands.registerCommand('matlab.wsb.editValue', (context: { varName: string } | undefined) => {
                if (context?.varName == null) return
                this.postToWebview({ type: 'focusValueInput', variable: context.varName })
            }),
            vscode.commands.registerCommand('matlab.wsb.renameVariable', (context: { varName: string } | undefined) => {
                if (context?.varName == null) return
                this.postToWebview({ type: 'focusNameInput', variable: context.varName })
            }),
            // With several rows selected, the menu context carries the selection and the command goes back through the
            // webview, which owns the selection and knows about all-variables mode.
            vscode.commands.registerCommand('matlab.wsb.deleteVariable', (context: WorkspaceRowMenuContext | undefined) => {
                if (context?.varName == null) return
                if (context.wsbMultiSelect === true) {
                    this.postToWebview({ type: 'deleteSelection' })
                    return
                }
                void this.handleDeleteVariables([context.varName])
            }),
            vscode.commands.registerCommand(OPEN_SELECTION_COMMAND, () => {
                this.postToWebview({ type: 'openSelection' })
            }),
            vscode.commands.registerCommand('matlab.wsb.sortAscending', (context: { columnName: string }) => {
                this.postToWebview({ type: 'sortFromContextMenu', column: context.columnName, direction: 'asc' })
            }),
            vscode.commands.registerCommand('matlab.wsb.sortDescending', (context: { columnName: string }) => {
                this.postToWebview({ type: 'sortFromContextMenu', column: context.columnName, direction: 'desc' })
            })
        )

        // If MATLAB is already connected when the provider is constructed, start immediately
        if (mvm.getMatlabState() === MatlabMVMConnectionState.CONNECTED) {
            this.onMatlabStateChanged(MatlabMVMConnectionState.CONNECTED)
        }
    }

    // ── WebviewViewProvider ───────────────────────────────────────────

    resolveWebviewView (
        webviewView: vscode.WebviewView,
        context: vscode.WebviewViewResolveContext,
        token: vscode.CancellationToken
    ): void {
        this.view = webviewView

        this.telemetryLogger.logEvent({
            eventKey: 'ML_VS_CODE_ACTIONS',
            data: { action_type: 'wsbPanelOpened', result: '' }
        })

        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [this.extensionContext.extensionUri]
        }

        // Render appropriate HTML based on current connection state
        if (this.mvm.getMatlabState() === MatlabMVMConnectionState.CONNECTED) {
            if (WorkspaceBrowserProvider.isSupported(this.mvm.getMatlabRelease())) {
                webviewView.webview.html = getWebviewHtml(webviewView.webview, this.extensionContext.extensionUri)
            } else {
                webviewView.webview.html = getUnsupportedHtml()
            }
        } else {
            webviewView.webview.html = getDisconnectedHtml()
        }

        // Route messages from the webview to the handler
        this.own(
            webviewView.webview.onDidReceiveMessage((msg: Record<string, unknown>) => {
                this.onWebviewMessage(msg)
            })
        )

        webviewView.onDidDispose(() => {
            this.telemetryLogger.logEvent({
                eventKey: 'ML_VS_CODE_ACTIONS',
                data: { action_type: 'wsbPanelClosed', result: '' }
            })
        })
    }

    // ── MATLAB Lifecycle ─────────────────────────────────────────────

    private onMatlabStateChanged (newState: MatlabMVMConnectionState): void {
        if (newState === MatlabMVMConnectionState.CONNECTED) {
            this.requiresPrime = WorkspaceBrowserProvider.needsPrime(this.mvm.getMatlabRelease())
            this.onMatlabConnected()
        } else {
            this.requiresPrime = false
            this.onMatlabDisconnected()
        }
    }

    private onMatlabConnected (): void {
        if (!WorkspaceBrowserProvider.isSupported(this.mvm.getMatlabRelease())) {
            if (this.view != null) {
                this.view.webview.html = getUnsupportedHtml()
            }
            return
        }

        // Refresh the webview HTML so the script and styles are loaded
        if (this.view != null) {
            this.view.webview.html = getWebviewHtml(this.view.webview, this.extensionContext.extensionUri)
        }

        // Start the MATLAB workspace browser backend
        void this.mvm.eval(
            'internal.matlab.desktop_workspacebrowser.MobileWorkspaceBrowser.startup;',
            false
        )

        // Request initial workspace size from the language server
        this.notifier.sendNotification(Notification.WSBClientMessage, { type: 'GetSize' })
    }

    private onMatlabDisconnected (): void {
        // Clear all cached data so stale values are never shown after reconnection
        this.cachedRows = undefined
        this.cachedColumns = undefined
        this.numRows = 0
        this.numColumns = 0
        this.maxVarsMessageShown = false
        this.cancelPendingDataRequest()
        this.cancelPendingPrime()

        if (this.view != null) {
            this.view.webview.html = getDisconnectedHtml()
        }
    }

    // ── Version Gate ─────────────────────────────────────────────────

    // Returns true if the given MATLAB release string meets the minimum version for workspace browser
    static isSupported (release: string | null): boolean {
        if (release == null || release === '') return false
        return release >= WSB_MINIMUM_RELEASE
    }

    static needsPrime (release: string | null): boolean {
        if (release == null || release === '') return false
        return release >= WSB_MINIMUM_RELEASE && release <= 'R2023b'
    }

    // Begins with a letter, contains only alphanumeric/underscore, max 2048 characters
    static isValidMatlabIdentifier (name: string): boolean {
        return name.length > 0 && name.length <= 2048 && (/^[a-zA-Z]\w*$/).test(name)
    }

    // ── Server Message Handling ──────────────────────────────────────

    private onServerMessage (msg: Record<string, unknown>): void {
        if (msg?.type == null) return

        switch (msg.type) {
            case 'Size':
                this.handleSizeMessage(msg)
                break
            case 'Columns':
                this.handleColumnsMessage(msg)
                break
            case 'Data':
                this.handleDataMessage(msg)
                break
            case 'DataChanged':
                this.handleDataChangedMessage(msg)
                break
            case 'InternalError':
                console.error('Workspace Browser server error:', msg.message)
                break
            case 'WorkspaceBrowserStarted':
                this.notifier.sendNotification(Notification.WSBClientMessage, { type: 'GetSize' })
                this.notifier.sendNotification(Notification.WSBClientMessage, { type: 'GetVisibleColumns' })
                break
        }
    }

    private handleSizeMessage (msg: Record<string, unknown>): void {
        this.updateSizeAndColumns(msg.rowCount, msg.columnCount)
        this.checkMaxVariablesWarning()
        this.scheduleDataRequest()
    }

    private handleColumnsMessage (msg: Record<string, unknown>): void {
        const rawColumns = msg.columns as Array<Record<string, unknown>>
        if (rawColumns == null) return

        // Server sends 'column'; legacy format sent 'name'/'Name'. The fallback
        // chain accommodates both without requiring a server version check.
        this.cachedColumns = rawColumns.map((col: Record<string, unknown>): WorkspaceColumn => {
            const colName = String(col.column ?? col.name ?? col.Name ?? '')
            return {
                name: colName,
                label: WorkspaceBrowserProvider.getColumnLabel(colName, String(col.label ?? col.Label ?? colName)),
                sortable: colName !== 'Value',
                resizable: true
            }
        })

        this.postToWebview({ type: 'setColumns', columns: this.cachedColumns })
    }

    private handleDataMessage (msg: Record<string, unknown>): void {
        const rawData = msg.data as Array<Record<string, unknown>>
        if (rawData == null) return

        // Build a column-name → index map for extracting named fields from positional data
        const colIndex: Record<string, number> = {}
        if (this.cachedColumns != null) {
            this.cachedColumns.forEach((col: WorkspaceColumn, i: number) => { colIndex[col.name] = i })
        }

        this.cachedRows = rawData.map((row: Record<string, unknown>): WorkspaceVariable => {
            const fields: Record<string, string> = {}
            const dataArray = row.data as unknown[] | undefined

            if (dataArray != null && this.cachedColumns != null) {
                // Primary format: server sends { data: [val0, val1, ...], rowNum: N }
                // where the data array is positional, matching the cached column order.
                for (const col of this.cachedColumns) {
                    fields[col.name] = String(dataArray[colIndex[col.name]] ?? '')
                }
            } else {
                // Fallback: flat object with named fields (when columns haven't arrived yet
                // or the server uses the legacy per-field format instead of positional arrays)
                for (const key of Object.keys(row)) {
                    if (key === 'data' || key === 'rowNum') continue
                    fields[key] = String(row[key] ?? '')
                }
            }

            return { name: fields.Name ?? '', fields }
        })

        this.sendDataToWebview()

        this.workspaceRefreshedEmitter.fire(
            this.cachedRows.map((row: WorkspaceVariable): WorkspaceVariableSummary => ({
                name: row.name,
                className: row.fields.Class ?? '',
                size: row.fields.Size ?? ''
            }))
        )
    }

    private handleDataChangedMessage (msg: Record<string, unknown>): void {
        if (msg.columnCount !== undefined) {
            this.updateSizeAndColumns(msg.rowCount, msg.columnCount)
        }

        this.checkMaxVariablesWarning()
        this.scheduleDataRequest()
    }

    // Shared logic for updating cached row/column counts from Size and DataChanged messages
    private updateSizeAndColumns (rawRowCount: unknown, rawColumnCount: unknown): void {
        const parsedColumnCount = Number(rawColumnCount)
        const newColumnCount = Math.max(0, Math.floor(Number.isNaN(parsedColumnCount) ? 0 : parsedColumnCount))
        if (newColumnCount !== this.numColumns) {
            this.notifier.sendNotification(Notification.WSBClientMessage, { type: 'GetVisibleColumns' })
        }
        const parsedRowCount = Number(rawRowCount)
        this.numRows = Math.max(0, Math.floor(Number.isNaN(parsedRowCount) ? 0 : parsedRowCount))
        this.numColumns = newColumnCount
    }

    // ── Webview Message Handling ─────────────────────────────────────

    private onWebviewMessage (msg: Record<string, unknown>): void {
        switch (msg.type) {
            case 'ready':
                this.handleWebviewReady()
                break
            case 'editValue':
                void this.handleEditValue(msg.variable as string, msg.newValue as string)
                break
            case 'renameVariable':
                void this.handleRenameVariable(msg.variable as string, msg.newName as string)
                break
            case 'deleteVariables':
                void this.handleDeleteVariables(msg.variables as string[])
                break
            case 'deleteAllVariables':
                void this.handleDeleteAllVariables()
                break
            case 'openVariables':
                void this.handleOpenVariables(msg.variables as string[])
                break
            case 'openAllVariables':
                void this.handleOpenVariables(this.allVariableNames())
                break
            case 'copyAllVariableNames':
                void vscode.env.clipboard.writeText(this.allVariableNames().join('\t'))
                break
            case 'stateChanged':
                this.handleStateChanged(msg.state as SavedState)
                break
            case 'openMaxVariablesSetting':
                this.telemetryLogger.logEvent({
                    eventKey: 'ML_VS_CODE_ACTIONS',
                    data: { action_type: 'wsbChangeLimitClicked', result: '' }
                })
                void vscode.commands.executeCommand('workbench.action.openSettings', MAX_VARS_SETTING_ID)
                break
            case 'openVariable':
                void vscode.commands.executeCommand('matlab.openVariableViewer', msg.variable as string)
                break
        }
    }

    // Send cached columns, data, and state to the webview when it signals readiness
    private handleWebviewReady (): void {
        // Always send columns so the header is visible immediately
        const columnsToSend = this.cachedColumns ?? DEFAULT_COLUMNS
        this.postToWebview({ type: 'setColumns', columns: columnsToSend })

        if (this.cachedRows != null) {
            this.sendDataToWebview()
        }
        if (this.savedState != null) {
            this.postToWebview({ type: 'setState', state: this.savedState })
        }

        // If no cached data exists, request fresh data from the server
        if (this.cachedRows == null) {
            this.notifier.sendNotification(Notification.WSBClientMessage, { type: 'GetSize' })
        }
    }

    // Assign a new value to a MATLAB variable in the active workspace
    private async handleEditValue (variable: string, newValue: string): Promise<void> {
        try {
            await this.mvm.getReadyPromise()
        } catch {
            this.telemetryLogger.logEvent({ eventKey: 'ML_VS_CODE_ACTIONS', data: { action_type: 'wsbEditValue', result: 'notReady' } })
            this.postToWebview({ type: 'operationError', operation: 'editValue', variable, message: vscode.l10n.t('MATLAB is not ready') })
            return
        }

        try {
            const response = await this.evalInWorkspace(`${variable} = ${newValue};`)
            if ('error' in response) {
                this.telemetryLogger.logEvent({ eventKey: 'ML_VS_CODE_ACTIONS', data: { action_type: 'wsbEditValue', result: 'error' } })
                const message = this.extractErrorMessage(response.error)
                this.postToWebview({ type: 'operationError', operation: 'editValue', variable, message })
                this.showMatlabError('editValue', message)
            } else {
                this.telemetryLogger.logEvent({ eventKey: 'ML_VS_CODE_ACTIONS', data: { action_type: 'wsbEditValue', result: 'success' } })
            }
        } catch (e: unknown) {
            this.telemetryLogger.logEvent({ eventKey: 'ML_VS_CODE_ACTIONS', data: { action_type: 'wsbEditValue', result: 'error' } })
            const message = e instanceof Error ? e.message : String(e)
            this.postToWebview({ type: 'operationError', operation: 'editValue', variable, message })
            this.showMatlabError('editValue', message)
        }
    }

    // Rename a variable by assigning to the new name and clearing the old one in the active workspace
    private async handleRenameVariable (oldName: string, newName: string): Promise<void> {
        if (!WorkspaceBrowserProvider.isValidMatlabIdentifier(newName)) {
            this.telemetryLogger.logEvent({ eventKey: 'ML_VS_CODE_ACTIONS', data: { action_type: 'wsbRenameVariable', result: 'invalidName' } })
            const message = vscode.l10n.t({
                message: '\'{variableName}\' is not a valid MATLAB variable name. Names must begin with a letter, contain only letters/digits/underscores, and not exceed 2048 characters.',
                args: { variableName: newName },
                comment: 'The identifier rules describe MATLAB syntax and should not be localized into language-specific identifier rules.'
            })
            this.postToWebview({ type: 'operationError', operation: 'rename', variable: oldName, message })
            this.showMatlabError('rename', message)
            return
        }

        // Client-side duplicate check against cached workspace state
        if (this.cachedRows?.some((row: WorkspaceVariable) => row.name === newName) === true) {
            this.telemetryLogger.logEvent({ eventKey: 'ML_VS_CODE_ACTIONS', data: { action_type: 'wsbRenameVariable', result: 'duplicate' } })
            const message = vscode.l10n.t(
                'A variable named "{variableName}" already exists',
                { variableName: newName }
            )
            this.postToWebview({ type: 'operationError', operation: 'rename', variable: oldName, message })
            this.showMatlabError('rename', message)
            return
        }

        try {
            await this.mvm.getReadyPromise()
        } catch {
            this.telemetryLogger.logEvent({ eventKey: 'ML_VS_CODE_ACTIONS', data: { action_type: 'wsbRenameVariable', result: 'notReady' } })
            this.postToWebview({ type: 'operationError', operation: 'rename', variable: oldName, message: vscode.l10n.t('MATLAB is not ready') })
            return
        }

        try {
            const response = await this.evalInWorkspace(`${newName} = ${oldName}; clear('${oldName}');`)
            if ('error' in response) {
                this.telemetryLogger.logEvent({ eventKey: 'ML_VS_CODE_ACTIONS', data: { action_type: 'wsbRenameVariable', result: 'error' } })
                const message = this.extractErrorMessage(response.error)
                this.postToWebview({ type: 'operationError', operation: 'rename', variable: oldName, message })
                this.showMatlabError('rename', message)
            } else {
                this.variableRenamedEmitter.fire({ oldName, newName })
                this.telemetryLogger.logEvent({ eventKey: 'ML_VS_CODE_ACTIONS', data: { action_type: 'wsbRenameVariable', result: 'success' } })
            }
        } catch (e: unknown) {
            this.telemetryLogger.logEvent({ eventKey: 'ML_VS_CODE_ACTIONS', data: { action_type: 'wsbRenameVariable', result: 'error' } })
            const message = e instanceof Error ? e.message : String(e)
            this.postToWebview({ type: 'operationError', operation: 'rename', variable: oldName, message })
            this.showMatlabError('rename', message)
        }
    }

    // Deletes the variables with one clear after one confirmation. The list is
    // fixed before the dialog opens, so a variable created meanwhile is not cleared.
    private async handleDeleteVariables (variables: string[]): Promise<void> {
        if (variables.length === 0) return
        // MATLAB never reports a name that fails this, so a failure means the message didn't come
        // from MATLAB's data; refusing it keeps the name from ever becoming code
        if (!variables.every((name: string) => WorkspaceBrowserProvider.isValidMatlabIdentifier(name))) {
            this.postToWebview({ type: 'deleteCancelled' })
            return
        }
        const quoted = variables.map((name: string) => `'${name}'`).join(',')
        await this.confirmAndClear(WorkspaceBrowserProvider.formatDeleteConfirmation(variables), `clear(${quoted});`, variables[0])
    }

    // Plain clear: only the variables in the active workspace, not functions, MEX files or globals as `clear all` would
    private async handleDeleteAllVariables (): Promise<void> {
        const message = vscode.l10n.t({
            message: 'Delete all {variableCount} variables from the workspace?',
            args: { variableCount: this.numRows.toLocaleString('en-US') },
            comment: 'Confirmation dialog message. Deletes every variable in the MATLAB workspace, including ones the Workspace panel does not display.'
        })
        await this.confirmAndClear(message, 'clear;', '')
    }

    static formatDeleteConfirmation (variables: string[]): string {
        // Same message and argument name as master's single-variable delete, so its existing translation is reused
        if (variables.length === 1) {
            return vscode.l10n.t(
                'Delete variable "{variableName}" from the workspace?',
                { variableName: variables[0] }
            )
        }
        const listed = variables.slice(0, DELETE_CONFIRMATION_NAME_LIMIT).join(', ')
        const more = variables.length - DELETE_CONFIRMATION_NAME_LIMIT
        // Separate whole sentences rather than an appended suffix, since word order around the list differs between languages
        if (more > 0) {
            return vscode.l10n.t({
                message: 'Delete {variableCount} variables from the workspace: {variableList} and {moreCount} more?',
                args: { variableCount: variables.length, variableList: listed, moreCount: more },
                comment: 'Confirmation dialog message. {variableList} is a comma-separated list of the first MATLAB variable names; {moreCount} is how many selected variables are not listed.'
            })
        }
        return vscode.l10n.t({
            message: 'Delete {variableCount} variables from the workspace: {variableList}?',
            args: { variableCount: variables.length, variableList: listed },
            comment: 'Confirmation dialog message. {variableList} is a comma-separated list of the selected MATLAB variable names.'
        })
    }

    // `errorVariable` names the row an operationError refers to, as the single delete always did
    private async confirmAndClear (message: string, command: string, errorVariable: string): Promise<void> {
        const deleteButton = vscode.l10n.t({
            message: 'Delete',
            comment: 'Confirmation dialog button. Deletes the selected MATLAB workspace variable.'
        })
        const confirmation = await vscode.window.showWarningMessage(message, { modal: true }, deleteButton)
        if (confirmation !== deleteButton) {
            this.telemetryLogger.logEvent({ eventKey: 'ML_VS_CODE_ACTIONS', data: { action_type: 'wsbDeleteVariable', result: 'cancelled' } })
            this.postToWebview({ type: 'deleteCancelled' })
            return
        }

        try {
            await this.mvm.getReadyPromise()
        } catch {
            this.telemetryLogger.logEvent({ eventKey: 'ML_VS_CODE_ACTIONS', data: { action_type: 'wsbDeleteVariable', result: 'notReady' } })
            this.postToWebview({ type: 'operationError', operation: 'delete', variable: errorVariable, message: vscode.l10n.t('MATLAB is not ready') })
            return
        }

        try {
            const response = await this.evalInWorkspace(command)
            if ('error' in response) {
                this.telemetryLogger.logEvent({ eventKey: 'ML_VS_CODE_ACTIONS', data: { action_type: 'wsbDeleteVariable', result: 'error' } })
                const errorMessage = this.extractErrorMessage(response.error)
                this.postToWebview({ type: 'operationError', operation: 'delete', variable: errorVariable, message: errorMessage })
                this.showMatlabError('delete', errorMessage)
            } else {
                this.telemetryLogger.logEvent({ eventKey: 'ML_VS_CODE_ACTIONS', data: { action_type: 'wsbDeleteVariable', result: 'success' } })
            }
        } catch (e: unknown) {
            this.telemetryLogger.logEvent({ eventKey: 'ML_VS_CODE_ACTIONS', data: { action_type: 'wsbDeleteVariable', result: 'error' } })
            const errorMessage = e instanceof Error ? e.message : String(e)
            this.postToWebview({ type: 'operationError', operation: 'delete', variable: errorVariable, message: errorMessage })
            this.showMatlabError('delete', errorMessage)
        }
    }

    // Opens in display order, one at a time, so the tabs appear top to bottom. Asks first above OPEN_WITHOUT_ASKING_LIMIT
    private async handleOpenVariables (variables: string[]): Promise<void> {
        if (variables.length === 0) return
        if (variables.length > OPEN_WITHOUT_ASKING_LIMIT) {
            const openButton = vscode.l10n.t({
                message: 'Open',
                comment: 'Confirmation dialog button. Opens every selected variable in the Variable Viewer.'
            })
            const answer = await vscode.window.showWarningMessage(
                vscode.l10n.t(
                    'You are about to open more than {limit} variables. Opening many variables at once can use a large amount of memory and make MATLAB less responsive. Do you want to continue opening {variableCount} variables?',
                    { limit: OPEN_WITHOUT_ASKING_LIMIT, variableCount: variables.length }
                ),
                { modal: true },
                openButton
            )
            if (answer !== openButton) return
        }
        for (const name of variables) {
            await vscode.commands.executeCommand('matlab.openVariableViewer', name)
        }
    }

    // Every variable, including those hidden by the display limit, in the browser's sort order. Used when every variable is selected
    private allVariableNames (): string[] {
        if (this.cachedRows == null) return []
        return this.sortRows(this.cachedRows).map((row: WorkspaceVariable) => row.name)
    }

    // Persist UI state (column widths, sort preferences) to workspace storage.
    // Re-sends sorted/capped data when sort preferences change.
    private handleStateChanged (state: SavedState): void {
        const sortChanged = state.sortColumn !== this.savedState?.sortColumn ||
            state.sortDirection !== this.savedState?.sortDirection
        this.savedState = state
        void this.extensionContext.workspaceState.update(WSB_STATE_KEY, state)

        if (sortChanged) {
            this.sendDataToWebview()
        }
    }

    // Executes a MATLAB command in the workspace the browser is currently displaying.
    // During debug, uses feval('eval', ...) to execute in the paused frame's workspace
    // while still receiving error responses through the feval channel.
    // Outside debug, uses evalin('base', ...) to target the base workspace.
    private async evalInWorkspace (command: string): Promise<{ error: unknown } | { result: unknown[] }> {
        if (this.mvm.isDebugging()) {
            return await this.mvm.feval('eval', 0, [command], false)
        }
        return await this.mvm.feval('evalin', 0, ['base', command], false)
    }

    // ── Prime Throttling ───────────────────────────────────────────────

    private schedulePrime (): void {
        if (this.primePending) return
        this.primePending = true
        this.primeThrottleTimer = setTimeout(() => {
            this.primeThrottleTimer = undefined
            void this.mvm.eval('workspace__init__2981022=1;clear workspace__init__2981022;', false).then(() => {
                this.primePending = false
            })
        }, PRIME_THROTTLE_MS)
    }

    private cancelPendingPrime (): void {
        if (this.primeThrottleTimer != null) {
            clearTimeout(this.primeThrottleTimer)
            this.primeThrottleTimer = undefined
        }
        this.primePending = false
    }

    // ── Data Request Throttling ──────────────────────────────────────

    // Coalesces rapid DataChanged events to avoid flooding the server with GetData requests
    private scheduleDataRequest (): void {
        // Empty workspace: bypass throttle and clear immediately
        if (this.numRows === 0) {
            this.cancelPendingDataRequest()
            this.cachedRows = []
            this.postToWebview({ type: 'setData', rows: [] })
            this.postToWebview({ type: 'setTruncationInfo', displayedCount: 0, totalCount: 0 })
            this.workspaceRefreshedEmitter.fire([])
            return
        }

        if (this.dataRequestPending) return
        this.dataRequestPending = true
        this.dataRequestTimer = setTimeout(() => {
            this.dataRequestPending = false
            this.dataRequestTimer = undefined
            this.requestData()
        }, DATA_THROTTLE_MS)
    }

    private cancelPendingDataRequest (): void {
        if (this.dataRequestTimer != null) {
            clearTimeout(this.dataRequestTimer)
            this.dataRequestTimer = undefined
        }
        this.dataRequestPending = false
    }

    private requestData (): void {
        this.notifier.sendNotification(Notification.WSBClientMessage, {
            type: 'GetData',
            startRow: 1,
            endRow: this.numRows + 1
        })
    }

    // Sorts the full cached dataset, caps to maxVariables, and sends to the webview
    private sendDataToWebview (): void {
        if (this.cachedRows == null) return

        const sorted = this.sortRows(this.cachedRows)
        const maxVariables = this.getMaxVariableCount()
        const capped = sorted.length > maxVariables ? sorted.slice(0, maxVariables) : sorted

        this.postToWebview({ type: 'setData', rows: capped })
        this.postToWebview({ type: 'setTruncationInfo', displayedCount: capped.length, totalCount: this.numRows })
    }

    private sortRows (data: WorkspaceVariable[]): WorkspaceVariable[] {
        const column = this.savedState?.sortColumn ?? ''
        const direction = this.savedState?.sortDirection ?? 'asc'
        if (column === '' || data.length === 0) return data

        const numeric = this.getSortMethod() === 'natural'
        const sorted = [...data]
        sorted.sort((a: WorkspaceVariable, b: WorkspaceVariable): number => {
            const aVal = a.fields[column] ?? ''
            const bVal = b.fields[column] ?? ''
            let cmp = aVal.localeCompare(bVal, undefined, { numeric, sensitivity: 'base' })
            if (cmp === 0) {
                cmp = a.name.localeCompare(b.name, undefined, { numeric, sensitivity: 'base' })
            }
            return direction === 'asc' ? cmp : -cmp
        })
        return sorted
    }

    // ── Max Variables Warning ────────────────────────────────────────

    private getMaxVariableCount (): number {
        return vscode.workspace.getConfiguration('MATLAB')
            .get<number>('maximumWorkspaceVariables', WSB_DEFAULT_MAX_VARIABLES)
    }

    private getSortMethod (): 'natural' | 'lexicographic' {
        return vscode.workspace.getConfiguration('MATLAB')
            .get<'natural' | 'lexicographic'>('workspaceSortMethod', 'natural')
    }

    // Show an info message when the workspace exceeds the configured variable limit
    private checkMaxVariablesWarning (): void {
        const max = this.getMaxVariableCount()
        if (this.numRows > max && !this.maxVarsMessageShown) {
            this.maxVarsMessageShown = true
            this.telemetryLogger.logEvent({ eventKey: 'ML_VS_CODE_ACTIONS', data: { action_type: 'wsbTruncationShown', result: '' } })
            const message = vscode.l10n.t(
                'The MATLAB workspace contains {workspaceVariables} variables, which exceeds the maximum number of variables to display in the Workspace panel ({maxWorkspaceVariable}).',
                { workspaceVariables: this.numRows, maxWorkspaceVariable: max }
            )

            void vscode.window.showInformationMessage(message, MAX_VARS_BUTTON_TEXT)
                .then((selection: string | undefined) => {
                    if (selection === MAX_VARS_BUTTON_TEXT) {
                        this.telemetryLogger.logEvent({ eventKey: 'ML_VS_CODE_ACTIONS', data: { action_type: 'wsbChangeLimitClicked', result: '' } })
                        void vscode.commands.executeCommand('workbench.action.openSettings', MAX_VARS_SETTING_ID)
                    }
                })
        }
    }

    // ── Webview HTML & Messaging ─────────────────────────────────────

    private postToWebview (message: ExtToWebview): void {
        if (this.view != null) {
            void this.view.webview.postMessage(message)
        }
    }

    // MATLAB feval errors arrive as { id, msg, status } objects.
    // Extracts the human-readable msg field for display in toast notifications.
    private extractErrorMessage (error: unknown): string {
        if (typeof error === 'string') return error
        if (error != null && typeof error === 'object' && 'msg' in error) {
            return String((error as { msg: unknown }).msg)
        }
        return String(error)
    }

    // Shows a persistent toast notification so the user knows why an operation failed.
    private showMatlabError (operation: 'editValue' | 'rename' | 'delete', errorMessage: string): void {
        switch (operation) {
            case 'editValue':
                void vscode.window.showErrorMessage(vscode.l10n.t(
                    'Edit failed: {errorMessage}', { errorMessage }
                ))
                break
            case 'rename':
                void vscode.window.showErrorMessage(vscode.l10n.t(
                    'Rename failed: {errorMessage}', { errorMessage }
                ))
                break
            case 'delete':
                void vscode.window.showErrorMessage(vscode.l10n.t(
                    'Delete failed: {errorMessage}', { errorMessage }
                ))
                break
        }
    }

    private static getColumnLabel (columnName: string, fallback: string): string {
        return DEFAULT_COLUMNS.find(column => column.name === columnName)?.label ?? fallback;
    }
}
