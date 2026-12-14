// Copyright 2026 The MathWorks, Inc.

/**
 * Represents a single MATLAB workspace variable with its display properties.
 * The `name` field is always present for row identity (selection, patching, context menus).
 * All column values live in `fields`, keyed by original-case column name.
 */
export interface WorkspaceVariable {
    name: string
    fields: Record<string, string>
}

/**
 * Defines the display and behavior properties for a single table column.
 * Received from the MATLAB language server via the Columns message.
 */
export interface WorkspaceColumn {
    name: string
    label: string
    sortable: boolean
    resizable: boolean
}

/**
 * Persisted UI state that survives webview disposal and MATLAB reconnection.
 * Stored in vscode.ExtensionContext.workspaceState under the key 'wsb-state'.
 */
export interface SavedState {
    columnWidths?: Record<string, number>
    sortColumn?: string
    sortDirection?: 'asc' | 'desc'
}

/**
 * Messages sent from the extension host to the webview.
 * Discriminated union on the 'type' field for exhaustive switch handling.
 */
export type ExtToWebview =
    | { type: 'setData', rows: WorkspaceVariable[] }
    | { type: 'setColumns', columns: WorkspaceColumn[] }
    | { type: 'setState', state: SavedState }
    | { type: 'setTruncationInfo', displayedCount: number, totalCount: number }
    | { type: 'themeChanged' }
    | { type: 'operationError', operation: string, variable: string, message: string }
    | { type: 'sortFromContextMenu', column: string, direction: 'asc' | 'desc' }
    | { type: 'focusValueInput', variable: string }
    | { type: 'focusNameInput', variable: string }
    | { type: 'deleteSelection' }
    // A delete the webview asked for won't happen (cancelled or refused), so it stops waiting for it
    | { type: 'deleteCancelled' }
    | { type: 'openSelection' }

/**
 * Messages sent from the webview to the extension host.
 * Discriminated union on the 'type' field for exhaustive switch handling.
 */
export type WebviewToExt =
    | { type: 'ready' }
    | { type: 'editValue', variable: string, newValue: string }
    | { type: 'renameVariable', variable: string, newName: string }
    | { type: 'deleteVariables', variables: string[] }
    | { type: 'deleteAllVariables' }
    | { type: 'stateChanged', state: SavedState }
    | { type: 'openMaxVariablesSetting' }
    | { type: 'openVariable', variable: string }
    | { type: 'openVariables', variables: string[] }
    | { type: 'openAllVariables' }
    | { type: 'copyAllVariableNames' }

/**
 * Context the webview puts on <tbody> for the row context menu. VS Code merges it into
 * every row's context, so menu commands and `enablement` clauses see the selection.
 */
export interface WorkspaceSelectionContext {
    wsbMultiSelect?: boolean
    wsbAllVariables?: boolean
    selectedVarNames?: string[]
}

/** Internal command (no menu entry) that opens the browser's selection; see VariableViewerPanelManager */
export const OPEN_SELECTION_COMMAND = 'matlab.wsb.openSelection'

/** The argument a row context menu command receives: the row's context merged with tbody's */
export interface WorkspaceRowMenuContext extends WorkspaceSelectionContext {
    varName: string
}
