// Copyright 2026 The MathWorks, Inc.

import { CopyProgressMode, CopyRefusalReason, CopySummary, ResolvedCopySelection } from './copy/CopyTypes'

// ── Shared Data Structures ──────────────────────────────────────

/** Identifies a named row or column in a MATLAB variable (e.g. table variable names, row names). */
export interface LabelInfo {
    readonly id: string
    readonly name: string
}

/** Describes the shape and classification of a MATLAB workspace variable. */
export interface VariableMetadata {
    dataType: string
    size: readonly number[]
    isSparse: boolean
    isTall: boolean
}

/** Column label metadata for a variable with named columns (e.g. table variable names). */
export interface VariableColumns {
    labels?: readonly LabelInfo[]
}

/** Row label metadata for a variable with named rows (e.g. table row names). */
export interface VariableRows {
    labels?: readonly LabelInfo[]
}

/** A rectangular page of cell string values returned by the server, anchored at a row/col origin. */
export interface CellPage {
    data: ReadonlyArray<readonly string[]>
    startRow: number
    startCol: number
}

// ── Extension Host → Server (via VVClientMessage notification) ──

/** Requests that the extension host can send to the MATLAB language server. */
export type VVClientRequest =
    /** Metadata and the first page. pageRows × pageCols is the page size; MATLAB has none of its own. */
    | { type: 'QueryVariable', varName: string, pageRows: number, pageCols: number }
    | { type: 'QueryPage', varName: string, startRow: number, startCol: number, pageRows: number, pageCols: number }
    /** One copy slice. Formatted by the same MATLAB code as grid pages, so copied text equals displayed text. */
    | { type: 'QueryCopyBlock', varName: string, copyId: number, startRow: number, startCol: number, numRows: number, numCols: number }
    /** A sliced copy ended, however it ended, so MATLAB can free its snapshot of the variable. */
    | { type: 'ReleaseCopy', copyId: number }

// ── Server → Extension Host (via VVServerMessage notification) ──

/** Responses the MATLAB language server sends back to the extension host. */
export type VVServerResponse =
    | { type: 'VariableResponse', varName: string, metadata: VariableMetadata, columns?: VariableColumns, rows?: VariableRows, cells?: CellPage, preview?: string }
    | { type: 'VariableChanged', varName: string, className: string, size: readonly number[] }
    | { type: 'VariableDeleted', varName: string }
    | { type: 'Error', varName: string, requestType: string, message: string }
    /** A copy slice. It carries the copy ID, so it reaches the copy job and never the grid's cache. */
    | { type: 'CopyBlockResponse', varName: string, copyId: number, startRow: number, startCol: number, data: ReadonlyArray<readonly string[]> }
    /** MATLAB couldn't produce a copy slice. Separate from Error, so it never reaches the grid's error banner. */
    | { type: 'CopyBlockError', varName: string, copyId: number, message: string }

// ── Extension Host → Webview ────────────────────────────────────

/** Messages the extension host posts to the Variable Viewer webview. */
export type ExtToVVWebview =
    | { type: 'variableResponse', varName: string, metadata: VariableMetadata, columns?: VariableColumns, rows?: VariableRows, rendererType: RendererType, cells?: CellPage, preview?: string }
    | { type: 'variableChanged', varName: string, metadata: VariableMetadata }
    | { type: 'variableDeleted', varName: string }
    | { type: 'variableRenamed', oldName: string, newName: string }
    | { type: 'dataStale' }
    | { type: 'error', varName: string, requestType: string, message: string }
    | { type: 'matlabState', connected: boolean, idle: boolean }
    | { type: 'themeChanged' }
    /** The user accepted the select-by-index box; the webview parses the text again against the current size. */
    | { type: 'selectByIndexAccepted', text: string }
    /** Copy was chosen in the grid's context menu; the webview copies as Ctrl+C does. */
    | { type: 'copySelection' }
    /** Select All was chosen in the grid's context menu; the webview selects as Ctrl+A does. */
    | { type: 'selectAll' }
    /** Copy as Expression was chosen in the grid's context menu; the webview replies with copyExpression. */
    | { type: 'copyExpressionSelection' }
    /** A copy result for the grid's hidden live region, for copies too small to show a notification. */
    | { type: 'copyAnnouncement', text: string }
    /** The copy this panel started has ended, so Esc no longer cancels anything. */
    | { type: 'copyEnded' }

// ── Webview → Extension Host ────────────────────────────────────

/** Messages the webview posts back to the extension host in response to user interaction. */
export type VVWebviewToExt =
    | { type: 'ready' }
    | { type: 'requestPage', varName: string, startRow: number, startCol: number }
    | { type: 'scrolled', scrollType: 'horizontal' | 'vertical' }
    | { type: 'reportViewportSize', width: number, height: number }
    /** Ctrl+G or a status bar click: open VS Code's input box for select by index, pre-filled with initialValue. */
    | { type: 'openSelectByIndex', varName: string, initialValue: string, numRows: number, numCols: number }
    /**
     * Instant copy: the selected cells, all loaded and under 1 MB of text. The host builds the text,
     * because only it knows the platform's line ending.
     */
    | { type: 'copyCells', varName: string, rows: ReadonlyArray<readonly string[]>, summary: CopySummary }
    /** Sliced copy: the host fetches the selection from MATLAB in slices. */
    | { type: 'startCopy', varName: string, selection: ResolvedCopySelection, estimatedChars: number, progress: CopyProgressMode, summary: CopySummary }
    /** The criteria check refused the copy; the host shows the error and offers Copy as Expression. */
    | { type: 'copyRefused', varName: string, reason: CopyRefusalReason, estimatedChars: number, expression: string, summary: CopySummary }
    /** Esc while this panel's copy is running: cancels that copy only. */
    | { type: 'cancelCopy', varName: string }
    /** Copy as Expression: the full selection expression for the clipboard. */
    | { type: 'copyExpression', varName: string, expression: string }

// ── Workspace Refresh Contract ──────────────────────────────────

/** Lightweight summary of a workspace variable, emitted by the Workspace Browser after a refresh. */
export interface WorkspaceVariableSummary {
    name: string
    className: string
    size: string
}

// ── Renderer Classification ────────────────────────────────────

/** Determines which content renderer is used to display a variable in the webview. */
export type RendererType = 'grid' | 'unsupported'

// ── Grid Coordinates ───────────────────────────────────────────

/**
 * A single cell, as the 1-based MATLAB row and column index into the variable, i.e. x(row, col).
 * These are data positions, not screen positions.
 */
export interface MatlabCellCoord {
    readonly row: number
    readonly col: number
}

/**
 * The data positions drawn on one axis, 1-based, in screen order, plus the position just outside
 * each end (null at the edge of the grid). Positions are listed rather than given as first/last so
 * that block edges stay correct once columns can be hidden or reordered.
 */
export interface MatlabRenderedAxis {
    readonly positions: readonly number[]
    readonly before: number | null
    readonly after: number | null
}

/** The rendered window (visible cells plus overscan) in 1-based MATLAB indices; the 1-based twin of ViewportModel's RenderedRange. */
export interface MatlabRenderedWindow {
    readonly rows: MatlabRenderedAxis
    readonly cols: MatlabRenderedAxis
}

// ── Selection State ────────────────────────────────────────────

/** Serializable state of one selection axis (rows or columns). Intervals are 1-based and inclusive. */
export interface AxisSelectionState {
    readonly all: boolean
    readonly intervals: ReadonlyArray<{ readonly start: number, readonly end: number }>
    readonly anchor: number | null
    readonly lead: number | null
}

// ── Grid View State ────────────────────────────────────────────

/** A user-applied width for the column at a 0-based position. */
export interface ColumnWidthAdjustment {
    readonly index: number
    readonly width: number
}

/** The whole selection: both axes, each with its ranges, "all" flag, anchor and lead. */
export interface GridSelectionState {
    readonly rows: AxisSelectionState
    readonly cols: AxisSelectionState
}

/**
 * Scroll position and selection of the grid viewport. There is no older `{ row, col }` shape to read:
 * saved state lasts only while the panel is open (no WebviewPanelSerializer, no retainContextWhenHidden),
 * so the build that reads it is always the build that wrote it.
 */
export interface GridViewportState {
    readonly scroll: { readonly scrollTop: number, readonly scrollLeft: number }
    /** Null only for an empty variable, which has no active cell. */
    readonly selection: GridSelectionState | null
}

/** Serializable snapshot of the grid renderer's view state, persisted via the VS Code webview state API. */
export interface GridViewState {
    readonly matlabClass: string
    readonly viewport: GridViewportState
    readonly columnWidths: readonly ColumnWidthAdjustment[]
}

/**
 * Saved view state that passed validation against the current variable (same class). A selection that
 * no longer fits is clipped when it is applied, not discarded, so the viewport always comes back.
 */
export interface RestoredGridViewState {
    readonly viewport: GridViewportState
    readonly columnWidths: readonly ColumnWidthAdjustment[]
}

// ── Content Renderer Contract ──────────────────────────────────

/**
 * Contract for a pluggable content renderer inside the Variable Viewer webview.
 * Each renderer owns its own DOM subtree within the content root and handles
 * messages relevant to its display mode.
 */
export interface ContentRenderer {
    /**
     * Creates the renderer's DOM structure inside the given container element.
     * @param container - The parent element that the renderer should populate.
     */
    mount: (container: HTMLElement) => void

    /**
     * Handles an incoming message from the extension host.
     * @param msg - The message dispatched by the PanelHost.
     */
    handleMessage: (msg: ExtToVVWebview) => void

    /**
     * Updates the variable name this renderer uses for outgoing messages and ARIA labels.
     * @param newName - The new variable name after a rename.
     */
    setVarName: (newName: string) => void

    /**
     * Notifies the renderer of a change in MATLAB connection or idle state.
     * @param connected - Whether MATLAB is currently connected.
     * @param idle - Whether MATLAB is idle (not executing a command).
     */
    onMatlabState: (connected: boolean, idle: boolean) => void

    /** Tears down event listeners and clears DOM nodes owned by this renderer. */
    dispose: () => void
}

// ── Constants ───────────────────────────────────────────────────

/** MATLAB class names that can be displayed using the virtual grid renderer. */
export const SUPPORTED_NUMERIC_CLASSES: ReadonlySet<string> = new Set([
    'double', 'single',
    'int8', 'int16', 'int32', 'int64',
    'uint8', 'uint16', 'uint32', 'uint64',
    'logical'
])

/** MATLAB class names that produce tabular data viewable in the grid renderer. */
export const SUPPORTED_TABULAR_CLASSES: ReadonlySet<string> = new Set([
    'table'
])
