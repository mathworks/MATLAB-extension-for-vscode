// Copyright 2026 The MathWorks Inc.

/**
 * Client-side Live Script Preview Panel Manager
 *
 * Manages one or more webview panels that render .m live scripts using
 * a TypeScript parser + HTML renderer — no MATLAB connection required.
 *
 * Supports a single "following" (unlocked) preview that tracks editor focus,
 * plus any number of locked previews pinned to specific files.
 */

import * as vscode from 'vscode'
// The renderer submodule, imported by path like the server rather than as an npm dependency.
// npm treats a linked package's devDependencies as production, so vsce would ship them.
// The same relative path resolves from src/ for tsc and from out/ at runtime.
import type { Theme } from '../../live-script-renderer'
import { isLiveScript as isLiveScriptText, renderBody } from '../../live-script-renderer'
import { DOCUMENT_STYLES_ID } from './types'
import type { Blobs, ExtToWebview, MatlabSession } from './types'
import { RENDERING_INDICATOR_CSS, renderingIndicatorHtml } from './renderingIndicator'
import { getHtmlLang, getL10nBundleScriptTag, getNonce } from '../utils/webviewUtils'
import { extractBlobs, resolveLocalImages } from './blobs'

// Offered when a `matlab:` or `docid:` link is clicked with no session. Runs the same command
// the MATLAB status bar item does, rather than reimplementing connection logic.
const CONNECT_ACTION = vscode.l10n.t('Connect to MATLAB')
const CONNECTION_STATUS_COMMAND = 'matlab.changeMatlabConnection'

/** The tab title of a preview of `fileName`, marked when the preview is locked to it. */
function previewTitle (fileName: string, locked: boolean): string {
    return locked
        ? vscode.l10n.t({
            message: '[Preview] {fileName}',
            args: { fileName },
            comment: 'Tab title of a Live Script Preview locked to one file. {fileName} is the file name, e.g. "analysis.m".'
        })
        : vscode.l10n.t({
            message: 'Preview {fileName}',
            args: { fileName },
            comment: 'Tab title of a Live Script Preview. {fileName} is the file name, e.g. "analysis.m".'
        })
}

/**
 * Whether `document` is a `.m` live script: MATLAB code whose markers the renderer
 * recognizes. The one test behind the context key, auto-open, following and the open
 * command, so the preview's buttons appear for exactly the files it will preview. In
 * production, this will be replaced by a MATLAB API call.
 */
function isLiveScript (document: vscode.TextDocument): boolean {
    return document.languageId === 'matlab' && isLiveScriptText(document.getText())
}

/** `value` as a single-quoted MATLAB char vector, with embedded quotes doubled. */
function matlabString (value: string): string {
    return `'${value.replace(/'/g, "''")}'`
}

interface PreviewInstance {
    panel: vscode.WebviewPanel
    document: vscode.TextDocument
    locked: boolean
    debounceTimer: ReturnType<typeof setTimeout> | undefined
    suppressEditorScroll: boolean
    disposed: boolean

    // ── Rendering ──
    // The page is loaded once, and every render after is sent as an `update`
    // message. Edits, renders and messages can interleave, so these keep the
    // preview converging on the document's current text:
    // - one render runs at a time, and a request during it folds into a single
    //   further render, which reads the text only once it starts;
    // - nothing is sent until the webview says `ready`, and only the latest
    //   render is ever sent;
    // - blobs are keyed by content hash, so the webview's cache can lack an
    //   image, which it then asks for, but never hold a wrong one.

    /** A render is in progress. */
    rendering: boolean
    /** Asked to render during a render, so another is due when it ends. */
    dirty: boolean
    /** The most recent render threw. */
    renderFailed: boolean
    /** What `latest` was rendered from, so an unchanged document is not rendered again. */
    renderedFrom: { document: vscode.TextDocument, version: number, theme: Theme } | undefined
    /** The latest render, kept to send once the webview is ready and to answer `needBlobs`. */
    latest: { html: string, styles: string, blobs: Blobs } | undefined
    /** The webview's script is listening. Set by its first `ready`; a reload sends another. */
    webviewReady: boolean
    /** Hashes the webview's blob cache holds, mirroring how it prunes on each update. */
    sentBlobs: Set<string>
}

/**
 * Manages the Live Script Preview webviews: at most one following preview, which shows
 * whichever live script is active, plus any number of previews locked to one file.
 *
 * Create one per extension, call `register` to hook up its commands and listeners, and
 * `dispose` it on deactivation.
 */
export class LiveScriptPreviewPanel {
    private instances: PreviewInstance[] = []
    // Commands and listeners from `register`, held for the panel manager's lifetime.
    private readonly registrations: vscode.Disposable[] = []
    // Listeners needed only while a preview is open; disposed as the last one closes.
    private readonly globalDisposables: vscode.Disposable[] = []
    private listenersRegistered = false
    // URIs of files whose following preview the user closed, so it is not auto-opened again
    // (e.g. on splitting the file's editor) while the file stays open.
    private readonly dismissed = new Set<string>()
    // Registered for the panel manager's lifetime rather than with the global listeners, which
    // are disposed as the last preview closes — the very moment this needs to react to.
    private readonly tabListener = vscode.window.tabGroups.onDidChangeTabs(e => {
        this.closeEmptyPreviewGroups(e.closed)
        this.forgetClosedDismissals()
    })

    /**
     * @param extensionUri The extension's root, from which the webview loads its script.
     * @param matlabSession Used only to run `matlab:` and `docid:` links. Optional so the
     * preview keeps working without a MATLAB session — rendering never needs one. Omitted
     * where MATLAB can never connect, as in VS Code for the Web; links then say so
     * rather than offering to connect.
     */
    constructor (
        private readonly extensionUri: vscode.Uri,
        private readonly matlabSession?: MatlabSession
    ) {}

    /**
     * Register the preview's commands, and the listeners that keep the `matlab.isLiveScript`
     * context key current and open a preview automatically. Released by `dispose`.
     *
     * Separate from the constructor so tests can build a panel without registering commands
     * or setting context keys.
     */
    register (): void {
        this.registrations.push(
            vscode.commands.registerCommand('matlab.openLiveScriptPreviewToSide', async () => {
                await this.openPreviewToSide()
            }),
            vscode.commands.registerCommand('matlab.openLiveScriptPreview', async (uri?: vscode.Uri) => {
                await this.openPreviewOf(uri)
            }),
            vscode.commands.registerCommand('matlab.toggleLiveScriptPreviewLock', () => {
                this.toggleLock()
            }),
            vscode.commands.registerCommand('matlab.lockLiveScriptPreview', () => {
                this.setLocked(true)
            }),
            vscode.commands.registerCommand('matlab.unlockLiveScriptPreview', () => {
                this.setLocked(false)
            }),
            vscode.window.onDidChangeActiveTextEditor((editor) => {
                this.updateLiveScriptContext(editor)
                this.autoOpenIfNeeded(editor)
            }),
            vscode.workspace.onDidChangeTextDocument((e) => {
                const editor = vscode.window.activeTextEditor
                if (editor?.document === e.document) this.updateLiveScriptContext(editor)
            })
        )

        this.updateLiveScriptContext(vscode.window.activeTextEditor)
        this.autoOpenIfNeeded(vscode.window.activeTextEditor)
    }

    /**
     * Preview the active editor's file in the active editor group.
     *
     * Reveals a preview already locked to the file if there is one; otherwise points the
     * following preview at the file, creating it if needed. Clears a dismissal, so the file
     * auto-previews again. Does nothing without an active editor.
     */
    async openPreview (): Promise<void> {
        await this.open(vscode.ViewColumn.Active)
    }

    /**
     * Preview the active editor's file beside it, as `openPreview` does otherwise. A new
     * preview joins the group other previews are in rather than opening a group of its own.
     */
    async openPreviewToSide (): Promise<void> {
        await this.open(vscode.ViewColumn.Beside)
    }

    /** Lock the active preview if it is following, or unlock it if it is locked. Does nothing if no preview is active. */
    toggleLock (): void {
        const active = this.instances.find(i => i.panel.active)
        if (active == null) return

        this.setLocked(!active.locked)
    }

    /**
     * Lock or unlock the active preview. Does nothing if it is already in that
     * state, so a Lock or Unlock command run from a stale menu cannot flip it
     * the other way.
     *
     * Unlocking makes it the following preview: it replaces any other following preview,
     * and switches to the active editor's live script, if there is one.
     *
     * @param locked Whether the preview should stay on its current file.
     */
    setLocked (locked: boolean): void {
        const active = this.instances.find(i => i.panel.active)
        if (active == null || active.locked === locked) return

        active.locked = locked

        if (!active.locked) {
            const existingFollower = this.instances.find(i => !i.locked && i !== active)
            if (existingFollower != null) {
                existingFollower.panel.dispose()
            }

            const editor = vscode.window.activeTextEditor
            if (editor != null && isLiveScript(editor.document)) {
                active.document = editor.document
                void this.updatePreview(active)
            }
        }

        this.updatePanelTitle(active)
        void vscode.commands.executeCommand('setContext', 'matlab.previewIsLocked', active.locked)
    }

    /** Close every preview and release the commands and listeners this has registered. */
    dispose (): void {
        this.tabListener.dispose()
        while (this.registrations.length > 0) {
            this.registrations.pop()?.dispose()
        }
        this.disposeGlobalListeners()
        for (const inst of [...this.instances]) {
            inst.panel.dispose()
        }
        this.instances = []
    }

    // ─── Private ────────────────────────────────────────────────────────────

    /**
     * Open a preview of `uri`, shown in an editor first, or of the active editor when there is
     * no `uri` (the command run from the palette rather than the explorer).
     */
    private async openPreviewOf (uri: vscode.Uri | undefined): Promise<void> {
        if (uri != null) {
            const doc = await vscode.workspace.openTextDocument(uri)
            if (!isLiveScript(doc)) {
                void vscode.window.showErrorMessage(vscode.l10n.t('Preview is only supported for .m live scripts.'))
                return
            }
            await vscode.window.showTextDocument(doc)
        }
        await this.openPreview()
    }

    /** Set the `matlab.isLiveScript` context key, which shows the preview's menu items and buttons. */
    private updateLiveScriptContext (editor: vscode.TextEditor | undefined): void {
        const value = editor != null && isLiveScript(editor.document)
        void vscode.commands.executeCommand('setContext', 'matlab.isLiveScript', value)
    }

    /**
     * Open a following preview beside a newly active live script, unless the setting is off,
     * a following preview already exists, or the user closed this file's preview.
     */
    private autoOpenIfNeeded (editor: vscode.TextEditor | undefined): void {
        if (editor == null || !isLiveScript(editor.document)) return

        const config = vscode.workspace.getConfiguration('MATLAB')
        if (!(config.get<boolean>('showLiveScriptPreviewAutomatically') ?? true)) return

        const hasFollowing = this.instances.some(i => !i.locked)
        if (hasFollowing || this.dismissed.has(editor.document.uri.toString())) return

        void this.openPreviewToSide()
    }

    private async open (viewColumn: vscode.ViewColumn): Promise<void> {
        const editor = vscode.window.activeTextEditor
        if (editor == null) return

        const doc = editor.document
        this.dismissed.delete(doc.uri.toString())
        const lockedForFile = this.instances.find(i => i.locked && i.document.uri.toString() === doc.uri.toString())
        if (lockedForFile != null) {
            lockedForFile.panel.reveal(viewColumn)
            return
        }

        const following = this.instances.find(i => !i.locked)
        if (following != null) {
            following.document = doc
            this.updatePanelTitle(following)
            following.panel.reveal(viewColumn)
            await this.updatePreview(following)
        } else {
            const inst = this.createInstance(doc, this.newPreviewColumn(viewColumn))
            await this.updatePreview(inst)
        }

        if (!this.listenersRegistered) {
            this.registerGlobalListeners()
        }
    }

    /**
     * The column a new preview opens in: alongside the existing previews when
     * opening to the side.
     *
     * The preview's group is auto-locked (`workbench.editor.autoLockGroups` in
     * package.json) so files opened from a focused preview land elsewhere. VS
     * Code resolves `Beside` to a *new* group when the side group is locked, so
     * without an explicit column every new preview would get a group of its own.
     * An explicit column is honored even when that group is locked.
     */
    private newPreviewColumn (viewColumn: vscode.ViewColumn): vscode.ViewColumn {
        if (viewColumn !== vscode.ViewColumn.Beside) return viewColumn
        const existing = [...this.instances].reverse().find(i => i.panel.viewColumn != null)
        return existing?.panel.viewColumn ?? viewColumn
    }

    /**
     * Close the groups that closing a preview left empty.
     *
     * The preview's group is auto-locked (see `newPreviewColumn`), and VS Code never closes an
     * empty locked group. Left open, it makes the next preview opened to the side create yet
     * another group. Honors `workbench.editor.closeEmptyGroups` so users who keep empty groups
     * still can.
     *
     * VS Code always keeps one group, so when the preview's group is the last one it is unlocked
     * instead; otherwise files opened next would still be pushed into a new group beside it.
     */
    private closeEmptyPreviewGroups (closed: readonly vscode.Tab[]): void {
        for (const tab of closed) {
            const isPreview = tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith('matlabLiveScriptPreview')
            const group = tab.group
            if (!isPreview || group.tabs.length > 0 || !vscode.window.tabGroups.all.includes(group)) continue

            if (vscode.window.tabGroups.all.length === 1) {
                // The only group is necessarily the active one, which is what this command targets.
                void vscode.commands.executeCommand('workbench.action.unlockEditorGroup')
            } else if (vscode.workspace.getConfiguration('workbench.editor').get('closeEmptyGroups', true)) {
                void vscode.window.tabGroups.close(group)
            }
        }
    }

    /** Drop dismissals for files no longer open in any tab, so reopening one auto-previews it again. */
    private forgetClosedDismissals (): void {
        if (this.dismissed.size === 0) return

        const open = this.openFileUris()
        for (const uri of this.dismissed) {
            if (!open.has(uri)) this.dismissed.delete(uri)
        }
    }

    private openFileUris (): Set<string> {
        const open = new Set<string>()
        for (const group of vscode.window.tabGroups.all) {
            for (const tab of group.tabs) {
                if (tab.input instanceof vscode.TabInputText) open.add(tab.input.uri.toString())
            }
        }
        return open
    }

    private createInstance (doc: vscode.TextDocument, viewColumn: vscode.ViewColumn): PreviewInstance {
        const baseName = doc.fileName.split(/[/\\]/).pop() ?? doc.fileName
        const panel = vscode.window.createWebviewPanel(
            'matlabLiveScriptPreview',
            previewTitle(baseName, false),
            viewColumn,
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                // The script bundle in out/, and the script's folder for its relative images.
                localResourceRoots: this.resourceRoots(this.scriptFolder(doc))
            }
        )

        const inst: PreviewInstance = {
            panel,
            document: doc,
            locked: false,
            debounceTimer: undefined,
            suppressEditorScroll: false,
            disposed: false,
            rendering: false,
            dirty: false,
            renderFailed: false,
            renderedFrom: undefined,
            latest: undefined,
            webviewReady: false,
            sentBlobs: new Set()
        }

        // The page carries the rendering indicator until the first update replaces it.
        panel.webview.html = this.getShellHtml(panel.webview)

        panel.onDidDispose(() => {
            inst.disposed = true
            if (inst.debounceTimer != null) clearTimeout(inst.debounceTimer)
            // Only while the file is open: a dismissal recorded after its last tab closed would
            // never be forgotten, and the file would never auto-preview again.
            const uri = inst.document.uri.toString()
            if (!inst.locked && this.openFileUris().has(uri)) this.dismissed.add(uri)
            this.instances = this.instances.filter(i => i !== inst)
            if (this.instances.length === 0) {
                this.disposeGlobalListeners()
            }
        })

        panel.onDidChangeViewState(() => {
            const isActive = panel.active
            void vscode.commands.executeCommand('setContext', 'matlab.previewIsActive', isActive)
            if (isActive) {
                void vscode.commands.executeCommand('setContext', 'matlab.previewIsLocked', inst.locked)
            }
        })

        panel.webview.onDidReceiveMessage((msg) => { this.handleWebviewMessage(inst, msg) })

        this.instances.push(inst)
        return inst
    }

    private handleWebviewMessage (inst: PreviewInstance, msg: { type?: unknown, [key: string]: unknown }): void {
        if (msg.type === 'ready') {
            // On first load or a reload: either way its blob cache is empty.
            inst.webviewReady = true
            inst.sentBlobs.clear()
            if (inst.latest != null) {
                this.sendLatest(inst)
            } else if (inst.renderFailed && !inst.rendering) {
                // The first render failed before the webview could hear about
                // it, so nothing would ever clear the page's indicator.
                void inst.panel.webview.postMessage({ type: 'renderDone' } satisfies ExtToWebview)
            }
        } else if (msg.type === 'needBlobs' && Array.isArray(msg.hashes)) {
            this.sendBlobs(inst, msg.hashes)
        } else if (msg.type === 'scrolled' && typeof msg.line === 'number') {
            this.revealEditorLine(inst, msg.line)
        } else if (msg.type === 'openUrl' && typeof msg.url === 'string') {
            void vscode.env.openExternal(vscode.Uri.parse(msg.url))
        } else if (msg.type === 'openFile' && typeof msg.url === 'string') {
            void this.openFileLink(inst, msg.url)
        } else if (msg.type === 'runMatlabCommand' && typeof msg.command === 'string') {
            void this.runMatlabCommand(msg.command)
        } else if (msg.type === 'openDoc' && typeof msg.id === 'string') {
            void this.openDocLink(inst, msg.id)
        }
    }

    private registerGlobalListeners (): void {
        this.listenersRegistered = true

        this.globalDisposables.push(
            vscode.workspace.onDidChangeTextDocument((e) => {
                for (const inst of this.instances) {
                    if (e.document === inst.document) {
                        this.scheduleUpdate(inst)
                    }
                }
            })
        )

        this.globalDisposables.push(
            vscode.window.onDidChangeActiveTextEditor((editor) => { this.followActiveEditor(editor) })
        )

        this.globalDisposables.push(
            vscode.window.onDidChangeActiveColorTheme(() => {
                for (const inst of this.instances) {
                    void this.updatePreview(inst)
                }
            })
        )

        this.globalDisposables.push(
            vscode.window.onDidChangeTextEditorVisibleRanges((event) => {
                for (const inst of this.instances) {
                    if (inst.suppressEditorScroll) continue
                    if (event.textEditor.document === inst.document) {
                        const topLine = event.visibleRanges[0]?.start.line ?? 0
                        void inst.panel.webview.postMessage({
                            type: 'scrollTo',
                            line: topLine + 1
                        })
                    }
                }
            })
        )
    }

    /**
     * Point the following preview at a newly active live script.
     *
     * Focus returning to the editor already shown, e.g. after a click into the
     * preview, fires this too. That needs no render: edits to the document
     * trigger their own update, and re-rendering would reload the webview for
     * nothing and, on a slow file, flash the rendering indicator.
     */
    private followActiveEditor (editor: vscode.TextEditor | undefined): void {
        if (editor == null || !isLiveScript(editor.document)) return

        const following = this.instances.find(i => !i.locked)
        if (following == null || following.document === editor.document) return

        following.document = editor.document
        this.updatePanelTitle(following)
        void this.updatePreview(following)
    }

    private updatePanelTitle (inst: PreviewInstance): void {
        const baseName = inst.document.fileName.split(/[/\\]/).pop() ?? inst.document.fileName
        inst.panel.title = previewTitle(baseName, inst.locked)
    }

    private revealEditorLine (inst: PreviewInstance, line: number): void {
        const editor = vscode.window.visibleTextEditors.find(
            e => e.document === inst.document
        )
        if (editor == null) return

        inst.suppressEditorScroll = true
        const pos = new vscode.Position(line - 1, 0)
        editor.revealRange(
            new vscode.Range(pos, pos),
            vscode.TextEditorRevealType.AtTop
        )
        setTimeout(() => { inst.suppressEditorScroll = false }, 150)
    }

    /**
     * Run the command carried by a `matlab:` link.
     *
     * With no session there is nothing to run, so the click is reported rather
     * than dropped: a link that silently does nothing is indistinguishable from a
     * broken preview. The message names the retry explicitly because the command
     * is *not* queued — connecting can take a while, and resuming a click the
     * user made minutes earlier against a document they may since have edited
     * would be surprising. Offering to connect is not the same as connecting;
     * the choice stays with the user.
     *
     * A preview created without a session (VS Code for the Web) has no MATLAB to
     * connect to, so it explains that instead, with no Connect button: the
     * connection command is not registered there, so the button would only fail.
     */
    private async runMatlabCommand (command: string): Promise<void> {
        if (this.matlabSession == null) {
            void vscode.window.showWarningMessage(vscode.l10n.t({
                message: 'This link requires MATLAB, which is unavailable in Visual Studio Code for the Web. To use the link, open the live script in an installed version of Visual Studio Code with MATLAB installed.',
                comment: 'Shown in VS Code for the Web when a link in the Live Script Preview needs MATLAB, for example a link that runs MATLAB code.'
            }))
            return
        }

        if (this.matlabSession.isConnected()) {
            this.matlabSession.evaluate(command)
            return
        }

        const choice = await vscode.window.showWarningMessage(
            vscode.l10n.t({
                message: 'MATLAB is not connected. Connect to MATLAB, and then retry.',
                comment: 'Shown when a link in the Live Script Preview needs MATLAB, which is not connected.'
            }),
            CONNECT_ACTION
        )
        if (choice === CONNECT_ACTION) {
            await vscode.commands.executeCommand(CONNECTION_STATUS_COMMAND)
        }
    }

    /**
     * Open the documentation page a `docid:` link names.
     *
     * An untitled document has no real path, so just use the tab name
     */
    private async openDocLink (inst: PreviewInstance, id: string): Promise<void> {
        const scriptPath = matlabString(inst.document.uri.fsPath)
        await this.runMatlabCommand(`helpview('docid', ${scriptPath}, ${matlabString(id)})`)
    }

    /**
     * Open a file a link points at, in the editor group of the live script that
     * contains the link.
     *
     * The column has to be explicit. The click comes from the webview, so the
     * preview's own group is the active one, and an unspecified column opens the
     * file on top of the preview — hiding the document the user clicked in. When
     * the script's editor is not visible, `Beside` still keeps it out of that group.
     *
     * Relative paths resolve against the directory of the live script that
     * contains the link, not the workspace root: a link like `./helper.m` is
     * written relative to the script the author was editing, and a live script
     * opened from outside any workspace has no root to resolve against.
     */
    private async openFileLink (inst: PreviewInstance, url: string): Promise<void> {
        const target = this.resolveFileUri(inst, url)
        if (target == null) return

        const scriptEditor = vscode.window.visibleTextEditors.find(e => e.document === inst.document)
        const viewColumn = scriptEditor?.viewColumn ?? vscode.ViewColumn.Beside

        try {
            const doc = await vscode.workspace.openTextDocument(target)
            await vscode.window.showTextDocument(doc, { viewColumn, preview: false })
        } catch {
            void vscode.window.showWarningMessage(vscode.l10n.t({
                message: "Live Script Preview: could not open '{url}'.",
                args: { url },
                comment: 'Shown when a file link in the Live Script Preview cannot be opened. {url} is the link target.'
            }))
        }
    }

    private resolveFileUri (inst: PreviewInstance, url: string): vscode.Uri | undefined {
        // A `file:` URL may be absolute (`file:///c:/x.m`) or the Live Editor's
        // own shorthand for a path relative to the script (`file:./helper.m`),
        // which `Uri.parse` would misread as an opaque URI.
        const stripped = url.startsWith('file:') ? url.slice('file:'.length) : url
        const path = stripped.replace(/^\/\/\//, '')

        if (path === '') return undefined

        if (/^([a-zA-Z]:|[/\\])/.test(path)) {
            return vscode.Uri.file(path)
        }

        const scriptDir = vscode.Uri.joinPath(inst.document.uri, '..')
        return vscode.Uri.joinPath(scriptDir, path)
    }

    private scheduleUpdate (inst: PreviewInstance): void {
        if (inst.debounceTimer != null) {
            clearTimeout(inst.debounceTimer)
        }
        inst.debounceTimer = setTimeout(() => {
            void this.updatePreview(inst)
        }, 200)
    }

    /**
     * Bring the preview up to date with its document. Requests made while a
     * render runs fold into one more render once it ends, so a burst of edits
     * costs at most one render beyond the one in progress.
     */
    private async updatePreview (inst: PreviewInstance): Promise<void> {
        if (inst.rendering) {
            inst.dirty = true
            return
        }
        inst.rendering = true
        try {
            do {
                inst.dirty = false
                await this.renderLatest(inst)
            } while (inst.dirty && !inst.disposed)
        } finally {
            inst.rendering = false
        }
    }

    private currentTheme (): Theme {
        const kind = vscode.window.activeColorTheme.kind
        return kind === vscode.ColorThemeKind.Dark || kind === vscode.ColorThemeKind.HighContrast ? 'dark' : 'light'
    }

    /** Whether `latest` already shows the document as it is now, in the current theme. */
    private isUpToDate (inst: PreviewInstance): boolean {
        const from = inst.renderedFrom
        return from != null && from.document === inst.document &&
            from.version === inst.document.version && from.theme === this.currentTheme()
    }

    private async renderLatest (inst: PreviewInstance): Promise<void> {
        if (inst.disposed || this.isUpToDate(inst)) return

        // Rendering blocks this thread, so the webview shows the indicator. It
        // has to be told before rendering starts, and this thread has to yield
        // for that to leave: otherwise it is sent only once rendering is over.
        // Before the webview is ready, its page already shows the indicator.
        if (inst.webviewReady) {
            await inst.panel.webview.postMessage({ type: 'rendering' } satisfies ExtToWebview)
        }
        await new Promise(resolve => setTimeout(resolve, 0))
        if (inst.disposed) return

        // Read only now, after the awaits, so the render is of the latest text.
        const document = inst.document
        const version = document.version
        const theme = this.currentTheme()
        try {
            const { bodyHtml, styles } = await renderBody(document.getText(), theme)
            const folder = this.scriptFolder(document)
            this.allowResourcesFrom(inst, folder)
            const webview = inst.panel.webview
            const extracted = extractBlobs(bodyHtml)
            const blobs = extracted.blobs
            const html = resolveLocalImages(extracted.html, folder == null
                ? undefined
                : relativePath => webview.asWebviewUri(vscode.Uri.joinPath(folder, relativePath)).toString())
            inst.latest = { html, styles, blobs }
            inst.renderedFrom = { document, version, theme }
            inst.renderFailed = false
            this.sendLatest(inst)
        } catch (err) {
            inst.renderFailed = true
            // An update would have cleared the indicator; without one, clear it here.
            if (inst.webviewReady && !inst.disposed) {
                void inst.panel.webview.postMessage({ type: 'renderDone' } satisfies ExtToWebview)
            }
            console.error('Live Script Preview: rendering failed', err)
        }
    }

    /** The folder a script's relative image paths resolve against; none for an untitled script. */
    private scriptFolder (document: vscode.TextDocument): vscode.Uri | undefined {
        return document.uri.scheme === 'untitled' ? undefined : vscode.Uri.joinPath(document.uri, '..')
    }

    /**
     * What the webview may load from disk: its script bundle, and the folder of
     * the script it shows, for that script's relative images. Nothing else in
     * the workspace.
     */
    private resourceRoots (folder: vscode.Uri | undefined): vscode.Uri[] {
        const bundle = vscode.Uri.joinPath(this.extensionUri, 'out')
        return folder != null ? [bundle, folder] : [bundle]
    }

    /** Point the webview's resource roots at `folder`, e.g. after a following preview changes script. */
    private allowResourcesFrom (inst: PreviewInstance, folder: vscode.Uri | undefined): void {
        const webview = inst.panel.webview
        const roots = this.resourceRoots(folder)
        const current = webview.options.localResourceRoots ?? []
        if (current.map(String).join('\n') === roots.map(String).join('\n')) return
        webview.options = { ...webview.options, localResourceRoots: roots }
    }

    /** Send the latest render, with the blobs the webview does not already hold. */
    private sendLatest (inst: PreviewInstance): void {
        if (!inst.webviewReady || inst.disposed || inst.latest == null) return
        const { html, styles, blobs } = inst.latest
        const unsent: Blobs = {}
        for (const [hash, uri] of Object.entries(blobs)) {
            if (!inst.sentBlobs.has(hash)) unsent[hash] = uri
        }
        void inst.panel.webview.postMessage({ type: 'update', html, styles, blobs: unsent } satisfies ExtToWebview)
        // The webview keeps exactly this render's blobs, dropping the rest.
        inst.sentBlobs = new Set(Object.keys(blobs))
    }

    /** Answer `needBlobs` from the latest render; a hash it no longer uses is skipped. */
    private sendBlobs (inst: PreviewInstance, hashes: unknown[]): void {
        if (inst.disposed || inst.latest == null) return
        const blobs: Blobs = {}
        for (const hash of hashes) {
            const uri = typeof hash === 'string' ? inst.latest.blobs[hash] : undefined
            if (uri != null) blobs[hash as string] = uri
        }
        void inst.panel.webview.postMessage({ type: 'blobs', blobs } satisfies ExtToWebview)
    }

    /**
     * The page each preview loads once. Content arrives afterwards as `update`
     * messages, so the page holds only the shell and the rendering indicator.
     */
    private getShellHtml (webview: vscode.Webview): string {
        const nonce = getNonce()
        const scriptUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this.extensionUri, 'out', 'livescriptpreview-bundle.js')
        )
        return `<!DOCTYPE html>
<html lang="${getHtmlLang()}">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy"
          content="default-src 'none'; style-src 'unsafe-inline'; img-src data: https://img.youtube.com ${webview.cspSource}; media-src data:; script-src 'nonce-${nonce}' ${webview.cspSource}; frame-src 'none'; form-action 'none';">
    <style id="${DOCUMENT_STYLES_ID}"></style>
    <style>${RENDERING_INDICATOR_CSS}</style>
</head>
<body>
    <div class="document"></div>
    ${renderingIndicatorHtml(vscode.l10n.t('Rendering…'))}
    ${getL10nBundleScriptTag()}
    <script nonce="${nonce}" src="${scriptUri.toString()}"></script>
</body>
</html>`
    }

    private disposeGlobalListeners (): void {
        this.listenersRegistered = false
        while (this.globalDisposables.length > 0) {
            const d = this.globalDisposables.pop()
            d?.dispose()
        }
    }
}
