// Copyright 2026 The MathWorks, Inc.

import { ContentRenderer, VariableMetadata, LabelInfo, ExtToVVWebview, VVWebviewToExt, GridViewState, GridViewportState, RestoredGridViewState, ColumnWidthAdjustment, MatlabCellCoord, MatlabRenderedAxis, MatlabRenderedWindow } from './types'
import { DEFAULT_CONFIG } from './grid/GridConfig'
import { ColumnLayout } from './grid/ColumnLayout'
import { ViewportModel, RenderedRange, ViewportRange } from './grid/ViewportModel'
import { ChunkCache } from './grid/ChunkCache'
import { ScrollEngine } from './grid/ScrollEngine'
import { GridSelectionModel, GestureTarget } from './grid/GridSelectionModel'
import { SelectionInput, ModifierState, bindingsForUserAgent } from './grid/SelectionInput'
import { PointerDragSession } from './grid/PointerDragSession'
import { DragAutoScroller, DragAxes } from './grid/DragAutoScroller'
import { mergePageLabels } from './grid/PageLabels'
import { SelectionAnnouncer } from './grid/SelectionAnnouncer'
import { SelectionText, VariableKind, formatStatusText, formatFullExpression, formatSpokenSelection, formatCellLabel, formatSelectionDescription } from './grid/SelectionFormatter'
import { parseSelectionExpression } from './grid/SelectionExpressionParser'
import { NavigationModel } from './grid/NavigationModel'
import { ColumnResizeModel } from './grid/ColumnResizeModel'
import { GridDomPool, GridScaffold, CellPool, cellElementId } from './grid/GridDomPool'
import { ViewStateManager } from './grid/ViewStateManager'
import { CopySummary, MatlabAvailability, ResolvedCopySelection } from './copy/CopyTypes'
import { chooseCopyPath } from './copy/CopyCriteria'
import { readLoadedSelection } from './copy/LoadedSelection'
import { estimateCopyChars } from './copy/CopySizeEstimator'
import { WORST_CASE_EOL_LENGTH, measureTsv } from './copy/TsvSerializer'
import { cellDisplayText } from './copy/CellText'
import * as l10n from '@vscode/l10n'

interface VsCodeApi {
    postMessage: (msg: VVWebviewToExt) => void
    getState: () => GridViewState | null
    setState: (state: GridViewState | null) => void
}

const config = DEFAULT_CONFIG

/**
 * A press becomes a drag only after the pointer moves this far, so a click never turns into a drag and
 * content moving under a still pointer can't select a second item.
 */
const DRAG_THRESHOLD_PX = 4

/**
 * Two presses on the same resize handle within this time are a double-click, which fits the column.
 * The grid detects it from its own presses because pointer capture sends the browser's dblclick to
 * the grid container rather than to the handle. 500 ms is the usual system double-click time.
 */
const RESIZE_DOUBLE_PRESS_MS = 500

/** The selection before a user action: compared afterwards to decide what, if anything, to announce. */
interface SelectionMoment {
    /** The full indexing expression without the variable name; equal expressions mean the same selection. */
    readonly expression: string
    readonly empty: boolean
    readonly active: MatlabCellCoord | null
}

/** none: say nothing; urgent: say it now, as for an emptied selection; selection: a selection summary, timed by the input kind. */
type Announcement =
    | { readonly kind: 'none' }
    | { readonly kind: 'urgent', readonly text: string }
    | { readonly kind: 'selection', readonly text: string }

const NO_CELLS_SELECTED = 'No cells selected'

/** The most cells the chunk cache can hold; a larger selection can't be fully loaded, so it isn't read. */
const CACHE_CAPACITY_CELLS = config.maxChunks * config.chunkRows * config.chunkCols

function sameCell (a: MatlabCellCoord | null, b: MatlabCellCoord | null): boolean {
    return a != null && b != null && a.row === b.row && a.col === b.col
}

/** Hidden description of the grid, read by screen readers when the grid gets focus. */
const GRID_HINT_ID = 'vv-grid-hint'
const GRID_HINT_TEXT = 'Press Ctrl+G to select by index. Press F6 to move focus out of the grid.'

/**
 * Status bar text when nothing is selected; the status bar is also the select-by-index button. A function,
 * not a constant, because the l10n bundle is configured only after this module loads.
 */
function selectByIndexHint (): string {
    return l10n.t('Select by index (Ctrl+G)')
}

/** State of the selection drag in progress; the gesture itself lives in GridSelectionModel. */
interface SelectionDrag {
    readonly target: GestureTarget
    readonly axes: DragAxes
    /** The selection at the press, to decide on release whether the drag needs announcing. */
    readonly before: SelectionMoment
    readonly startX: number
    readonly startY: number
    passedThreshold: boolean
    lastRow: number
    lastCol: number
}

/**
 * Virtual-scrolling grid renderer for numeric and tabular MATLAB variables.
 * Pre-allocates a fixed DOM node pool and recycles nodes on scroll by updating
 * attributes in place. Fetches data in chunks on demand as the user scrolls.
 */
export class GridRenderer implements ContentRenderer {
    private container: HTMLElement | null = null
    private gridOuter: HTMLElement | null = null
    private gridWrap: HTMLElement | null = null
    private colHeaderBar: HTMLElement | null = null
    private rowHeaderCol: HTMLElement | null = null
    private corner: HTMLElement | null = null
    private statusText: HTMLElement | null = null
    private statusBar: HTMLElement | null = null

    private scaffold: GridScaffold | null = null
    private pool: CellPool | null = null

    private metadata: VariableMetadata | null = null
    // Indexed by position in the whole variable: each response carries only its page's labels
    private columnLabels: Array<LabelInfo | undefined> = []
    private rowLabels: Array<LabelInfo | undefined> = []
    private cachedScrollTop: number = 0
    private cachedScrollLeft: number = 0
    private rafId: number | null = null
    private dirty: boolean = false
    private resizeObserver: ResizeObserver | null = null

    private readonly columnLayout = new ColumnLayout(config)
    private readonly viewportModel = new ViewportModel(config)
    private readonly chunkCache = new ChunkCache(config)
    private readonly scrollEngine = new ScrollEngine(config)
    private readonly selectionModel = new GridSelectionModel()
    private readonly navigationModel = new NavigationModel()
    private readonly selectionInput = new SelectionInput(
        this.selectionModel,
        this.navigationModel,
        bindingsForUserAgent(typeof navigator !== 'undefined' ? navigator.userAgent : '')
    )

    private readonly resizeModel = new ColumnResizeModel()
    private readonly domPool = new GridDomPool(config)
    private viewStateManager: ViewStateManager | null = null
    private autoScroller: DragAutoScroller | null = null
    /** At most one pointer drag at a time: a selection drag or a column resize. */
    private dragSession: PointerDragSession | null = null
    private selectionDrag: SelectionDrag | null = null
    /** The last press on a resize handle, so a second quick press on the same handle can fit the column. */
    private lastResizePress: { readonly dataCol: number, readonly time: number } | null = null
    private announcer: SelectionAnnouncer | null = null
    /** Always set by the host before the user can copy: the webview host reports it on mount (webview-host.ts). */
    private matlabAvailability: MatlabAvailability = 'idle'
    /** A copy this panel started is fetching from MATLAB, so Esc cancels it. */
    private copyRunning: boolean = false
    /** What the status bar was last built from; equal keys mean the text would be the same. */
    private lastStatusKey: string | null = null
    private lastScrollTop: number = 0
    private lastScrollLeft: number = 0
    private scrollTelemetryTimer: ReturnType<typeof setTimeout> | undefined

    /**
     * @param api - The VS Code webview API for posting messages to the extension host.
     * @param varName - The MATLAB variable name this renderer displays.
     */
    constructor (
        private readonly api: VsCodeApi,
        private varName: string
    ) {
        this.scrollEngine.onSettle(() => this.requestVisibleChunks())
        this.scrollEngine.onThrottledScroll(() => this.requestVisibleChunks(), 250)
    }

    /**
     * Creates the grid DOM structure (headers, viewport, status bar) inside the given container.
     * @param container - The parent element to populate with the grid layout.
     */
    mount (container: HTMLElement): void {
        this.container = container
        container.innerHTML = `
            <div class="vv-grid-outer">
                <div class="vv-corner"></div>
                <div class="vv-col-header-bar"></div>
                <div class="vv-row-header-col"></div>
                <div class="vv-grid-wrap" tabindex="-1"></div>
            </div>
            <span class="sr-only" id="${GRID_HINT_ID}">${GRID_HINT_TEXT}</span>
            <div class="vv-status-bar">
                <button type="button" class="vv-status-text" tabindex="-1" aria-keyshortcuts="Control+G"></button>
            </div>
        `
        this.gridOuter = container.querySelector('.vv-grid-outer') as HTMLElement
        this.gridWrap = container.querySelector('.vv-grid-wrap') as HTMLElement
        this.colHeaderBar = container.querySelector('.vv-col-header-bar') as HTMLElement
        this.rowHeaderCol = container.querySelector('.vv-row-header-col') as HTMLElement
        this.corner = container.querySelector('.vv-corner') as HTMLElement
        this.statusBar = container.querySelector('.vv-status-bar') as HTMLElement
        this.statusText = container.querySelector('.vv-status-text') as HTMLElement
        // Set as an attribute, not in the template, so a translation containing a quote can't break the markup
        this.statusText.setAttribute('title', selectByIndexHint())
        // The status bar is not a live region: it changes on every arrow key and every drag move, and the
        // screen reader already reads the active cell on each focus change. Announcements go through
        // the hidden announcer instead
        this.announcer = new SelectionAnnouncer(container)
        // Mouse entry point to select by index; keyboard users have Ctrl+G, so it is not a Tab stop
        this.statusText.addEventListener('click', this.handleStatusClick)

        this.gridWrap.addEventListener('scroll', this.handleGridScroll)
        this.gridWrap.addEventListener('focus', () => { this.gridOuter?.focus() })
        this.gridOuter.addEventListener('focus', this.handleGridFocus)
        this.gridOuter.addEventListener('blur', this.handleGridBlur)
        // Keys only while the grid has focus; a listener on document also caught keys meant for
        // other parts of the webview
        this.gridOuter.addEventListener('keydown', this.handleKeydown)
        // Every copy except the context menu's arrives as a copy event: Ctrl/Cmd+C and Edit → Copy
        // run VS Code's copy command, which fires it here on desktop; in a browser Ctrl/Cmd+C fires it directly
        document.addEventListener('copy', this.handleCopyEvent)
        // Tab stays captured by the grid, so screen reader users are told how to leave it (WCAG 2.1.2)
        this.gridOuter.setAttribute('aria-describedby', GRID_HINT_ID)
        this.updateMenuContext()

        // Press listeners go on elements that are never replaced, and find their target with closest()
        // and data-row/data-col, so pool reallocation and rebuilds can't lose or duplicate them
        this.gridWrap.addEventListener('pointerdown', this.handleCellPointerDown)
        this.colHeaderBar.addEventListener('pointerdown', this.handleColHeaderPointerDown)
        this.rowHeaderCol.addEventListener('pointerdown', this.handleRowHeaderPointerDown)
        this.corner.addEventListener('pointerdown', this.handleCornerPointerDown)
        this.autoScroller = new DragAutoScroller(this.gridWrap, (x, y) => this.extendSelectionDragTo(x, y))

        window.addEventListener('focus', () => {
            if (document.activeElement === document.body || document.activeElement === document.documentElement) {
                this.gridOuter?.focus()
            }
        })

        this.viewStateManager = new ViewStateManager(this.api, this.selectionModel, this.columnLayout, this.gridWrap)
        this.reportViewportSize()

        if (typeof ResizeObserver !== 'undefined') {
            this.resizeObserver = new ResizeObserver(() => {
                if (this.pool == null || this.gridWrap == null || this.scaffold == null) return
                const neededRows = Math.ceil(this.gridWrap.clientHeight / config.rowHeight) + 1 + 2 * config.overscanRows
                const neededCols = Math.ceil(this.gridWrap.clientWidth / config.minColWidth) + 1 + 2 * config.overscanCols
                if (neededRows > this.pool.poolRows || neededCols > this.pool.poolCols) {
                    this.scaffold.viewport.innerHTML = ''
                    this.scaffold.colHeaderBar.innerHTML = ''
                    this.scaffold.rowHeaderCol.innerHTML = ''
                    this.pool = this.domPool.allocate(this.scaffold, this.gridWrap.clientHeight, this.gridWrap.clientWidth)
                }
                this.reportViewportSize()
                this.markDirty()
            })
            this.resizeObserver.observe(this.gridWrap)
        }
    }

    /**
     * Routes an incoming message from the extension host to the appropriate handler.
     * @param msg - The message to handle.
     */
    handleMessage (msg: ExtToVVWebview): void {
        switch (msg.type) {
            case 'variableResponse':
                this.onVariableResponse(msg)
                break
            case 'dataStale':
                this.onDataStale()
                break
            case 'error':
                this.onError(msg.message)
                break
            case 'selectByIndexAccepted':
                this.onSelectByIndexAccepted(msg.text)
                break
            case 'copySelection':
                this.onMenuCopy()
                break
            case 'selectAll':
                this.onMenuSelectAll()
                break
            case 'copyExpressionSelection':
                this.copyExpression()
                break
            case 'copyAnnouncement':
                this.announcer?.announceNow(msg.text)
                break
            case 'copyEnded':
                this.copyRunning = false
                break
        }
    }

    setVarName (newName: string): void {
        this.varName = newName
        // The host cancels a running copy when its variable is renamed, and that copy's "ended" message
        // is addressed to the old name, so it would never arrive here
        this.copyRunning = false
        if (this.gridOuter != null) {
            this.gridOuter.setAttribute('aria-label', `${newName}`)
        }
        this.updateMenuContext()
        this.updateStatusBar()
    }

    /**
     * VS Code reads data-vscode-context from the element under the pointer and its ancestors to choose the
     * webview/context menu items and to pass to the chosen command. It is on the grid itself so cells,
     * headers and the menu keys (focus is on the grid) all get the menu, and it carries the variable name
     * so the command reaches this panel. Kept current on rename. The browser's own Cut/Copy/Paste items
     * stay hidden: the grid has no editable text.
     */
    private updateMenuContext (): void {
        this.gridOuter?.setAttribute('data-vscode-context', JSON.stringify({
            webviewSection: 'grid',
            varName: this.varName,
            preventDefaultContextMenuItems: true
        }))
    }

    /**
     * Receives MATLAB state updates. Copy uses them: loaded text can be copied whatever the state, but a
     * copy that needs MATLAB is refused while it is disconnected.
     * @param connected - Whether MATLAB is connected.
     * @param idle - Whether MATLAB is idle.
     */
    onMatlabState (connected: boolean, idle: boolean): void {
        if (!connected) {
            this.matlabAvailability = 'disconnected'
        } else {
            this.matlabAvailability = idle ? 'idle' : 'busy'
        }
    }

    /** Tears down all event listeners, timers, observers, and clears the DOM. */
    dispose (): void {
        this.cancelPointerDrag()
        this.autoScroller?.dispose()
        this.autoScroller = null
        if (this.gridWrap != null) {
            this.gridWrap.removeEventListener('scroll', this.handleGridScroll)
            this.gridWrap.removeEventListener('pointerdown', this.handleCellPointerDown)
        }
        if (this.gridOuter != null) {
            this.gridOuter.removeEventListener('focus', this.handleGridFocus)
            this.gridOuter.removeEventListener('blur', this.handleGridBlur)
        }
        this.colHeaderBar?.removeEventListener('pointerdown', this.handleColHeaderPointerDown)
        this.rowHeaderCol?.removeEventListener('pointerdown', this.handleRowHeaderPointerDown)
        this.corner?.removeEventListener('pointerdown', this.handleCornerPointerDown)
        this.gridOuter?.removeEventListener('keydown', this.handleKeydown)
        document.removeEventListener('copy', this.handleCopyEvent)
        this.statusText?.removeEventListener('click', this.handleStatusClick)
        if (this.resizeObserver != null) {
            this.resizeObserver.disconnect()
            this.resizeObserver = null
        }
        if (this.rafId != null) {
            cancelAnimationFrame(this.rafId)
            this.rafId = null
        }
        if (this.scrollTelemetryTimer != null) {
            clearTimeout(this.scrollTelemetryTimer)
            this.scrollTelemetryTimer = undefined
        }
        this.scrollEngine.dispose()
        this.viewStateManager?.dispose()
        this.viewStateManager = null
        this.chunkCache.clear()
        this.announcer?.dispose()
        this.announcer = null
        if (this.container != null) {
            this.container.innerHTML = ''
        }
        this.container = null
        this.gridOuter = null
        this.gridWrap = null
        this.colHeaderBar = null
        this.rowHeaderCol = null
        this.corner = null
        this.scaffold = null
        this.pool = null
    }

    // ── Message Handlers ────────────────────────────────────────────

    /**
     * Handles a variable response containing metadata and optional cell data.
     * Rebuilds the grid scaffold if the variable's structure changed, then renders.
     * @param msg - The variable response message.
     */
    private onVariableResponse (msg: Extract<ExtToVVWebview, { type: 'variableResponse' }>): void {
        const prevMetadata = this.metadata
        this.metadata = msg.metadata

        const structureChanged = prevMetadata == null ||
            msg.metadata.dataType !== prevMetadata.dataType ||
            msg.metadata.size[0] !== prevMetadata.size[0] ||
            msg.metadata.size[1] !== prevMetadata.size[1]

        if (structureChanged) {
            this.columnLabels = []
            this.rowLabels = []
        }
        mergePageLabels(this.columnLabels, msg.columns?.labels, msg.cells?.startCol ?? 0)
        mergePageLabels(this.rowLabels, msg.rows?.labels, msg.cells?.startRow ?? 0)

        const gridMissing = this.scaffold == null ||
            this.gridWrap == null ||
            !this.gridWrap.contains(this.scaffold.spacer)

        if (structureChanged || gridMissing) {
            // The scroll position is kept unless the class changed: a variable that grows in a loop
            // must not jump to the top on every update while its kept selection stays further down.
            // The browser clamps it to the new size
            const classChanged = prevMetadata == null || msg.metadata.dataType !== prevMetadata.dataType
            const fallbackScrollTop = classChanged ? 0 : this.cachedScrollTop
            const fallbackScrollLeft = classChanged ? 0 : this.cachedScrollLeft
            this.rebuildGrid(prevMetadata, msg.metadata, fallbackScrollTop, fallbackScrollLeft)
        }

        if (msg.cells != null) {
            this.chunkCache.store(msg.cells)
            this.updateStatusBar()
            this.renderVisibleCells()
            this.requestVisibleChunks()
            if (prevMetadata == null) this.gridOuter?.focus()
        } else if (structureChanged || gridMissing) {
            this.renderVisibleCells()
            if (prevMetadata == null) this.gridOuter?.focus()
        } else {
            this.renderVisibleCells()
            this.requestVisibleChunks()
        }
    }

    /**
     * Rebuilds the grid scaffold and carries column widths and viewport across the rebuild.
     * On the first response the carried state comes from the persisted webview state; on later
     * structure changes of the same class it comes from the live layout, so widths survive row
     * and column count changes while their positions still exist.
     * @param prevMetadata - Metadata from before this response, or null on the first response.
     * @param metadata - The variable metadata from this response.
     * @param fallbackScrollTop - Scroll offset to use when no saved viewport applies.
     * @param fallbackScrollLeft - Scroll offset to use when no saved viewport applies.
     */
    private rebuildGrid (prevMetadata: VariableMetadata | null, metadata: VariableMetadata, fallbackScrollTop: number, fallbackScrollLeft: number): void {
        // A drag ends before the rebuild and keeps what it selected so far; the selection is then
        // clipped to the new size like any other
        this.cancelPointerDrag()

        const restored: RestoredGridViewState | null = prevMetadata == null
            ? (this.viewStateManager?.restore(metadata) ?? null)
            : null

        const sameClass = prevMetadata != null && prevMetadata.dataType === metadata.dataType

        // Both must be read before setupVirtualGrid, which resets the layout and clips the selection
        let carriedWidths: readonly ColumnWidthAdjustment[] = []
        if (restored != null) {
            carriedWidths = restored.columnWidths
        } else if (sameClass) {
            carriedWidths = this.columnLayout.getAdjustments()
        }
        const carriedSelection = sameClass && this.selectionModel.getActive() != null
            ? this.selectionModel.toState()
            : null

        this.clearLoadedData()
        this.setupVirtualGrid()

        // There is always an active cell while the grid has data. Same class: the selection follows
        // row and column positions through the resize. First build or class change: (1,1),
        // unless restoreViewport below applies a saved selection
        if (carriedSelection != null) {
            this.selectionModel.applyState(carriedSelection)
        } else {
            this.selectionModel.resetToFirstCell()
        }

        // Widen the spacer before scrolling, otherwise the browser clamps scrollLeft to the default-width grid
        this.columnLayout.applyAdjustments(carriedWidths)
        if (this.scaffold != null) {
            this.domPool.updateSpacerWidth(this.scaffold, this.columnLayout)
        }

        if (restored != null) {
            this.restoreViewport(restored.viewport)
        } else if (this.gridWrap != null) {
            this.gridWrap.scrollTop = fallbackScrollTop
            this.gridWrap.scrollLeft = fallbackScrollLeft
        }
        this.onSelectionChanged()

        // Save immediately so widths for positions that no longer exist are purged from the persisted state
        this.viewStateManager?.save(metadata)
    }

    /**
     * Restores a saved scroll position and selection. The grid goes back to where the user left it,
     * not to the active cell, which may be out of view there; the next arrow key scrolls to it.
     * The browser clamps the scroll position if the variable has shrunk since it was saved.
     * @param viewport - The validated viewport state to restore.
     */
    private restoreViewport (viewport: GridViewportState): void {
        if (this.gridWrap == null) return
        this.gridWrap.scrollTop = viewport.scroll.scrollTop
        this.gridWrap.scrollLeft = viewport.scroll.scrollLeft
        if (viewport.selection != null) {
            // Clipped to the current size rather than discarded when it no longer fits
            this.selectionModel.applyState(viewport.selection)
        }
    }

    /**
     * Handles a stale-data notification by re-fetching visible chunks. Their old values stay on
     * screen until the replacements arrive, so the grid doesn't blank out (flicker) on every
     * workspace change. Off-screen chunks are dropped instead: an equal size doesn't mean equal
     * positions, so they must never show old values once scrolled into view.
     * The selection is kept: the size hasn't changed, only the values are reloaded.
     */
    private onDataStale (): void {
        const visibleRange = this.computeVisibleRange()
        if (visibleRange == null) {
            this.chunkCache.clear()
        } else {
            this.chunkCache.dropChunksOutside(visibleRange, this.viewportModel.getDimensions())
            this.chunkCache.markAllStale()
        }
        this.updateStatusBar()
        this.renderVisibleCells()
        this.requestVisibleChunks()
    }

    /**
     * Displays an error message in the status bar.
     * @param message - The error message text to show.
     */
    private onError (message: string): void {
        if (this.statusText == null) return
        this.statusText.textContent = l10n.t('Error: {message}', { message })
        this.statusText.classList.add('vv-error')
        // The error replaced the selection text, so the next update must rewrite it even if nothing changed
        this.lastStatusKey = null
        // A refresh that failed must not leave old values on screen beside the error
        this.chunkCache.dropStaleChunks()
        this.renderVisibleCells()
    }

    // ── Virtual Grid Setup ──────────────────────────────────────────

    /** Builds the grid scaffold, allocates the DOM pool, and sets up ARIA attributes. */
    private setupVirtualGrid (): void {
        if (this.gridWrap == null || this.gridOuter == null || this.colHeaderBar == null || this.rowHeaderCol == null || this.corner == null || this.metadata == null) return

        const [numRows, numCols] = this.getGridDimensions()
        this.columnLayout.computeWidths(numCols, this.columnLabels)
        this.viewportModel.setDimensions(numRows, numCols)
        this.selectionModel.setDimensions(numRows, numCols)

        this.scaffold = this.domPool.createScaffold(this.gridOuter, this.gridWrap, this.colHeaderBar, this.rowHeaderCol, this.corner, numRows, numCols, this.columnLayout, this.metadata.dataType)
        this.gridOuter.setAttribute('aria-label', `${this.varName}`)
        this.gridOuter.setAttribute('tabindex', '0')
        this.cachedScrollTop = 0
        this.cachedScrollLeft = 0

        this.pool = this.domPool.allocate(this.scaffold, this.gridWrap.clientHeight, this.gridWrap.clientWidth)

        const visibleRows = Math.max(1, Math.floor(this.gridWrap.clientHeight / config.rowHeight) - 1)
        this.navigationModel.setPageSize(visibleRows)
    }

    // ── rAF Gating ─────────────────────────────────────────────────

    /** Schedules a render on the next animation frame if one is not already pending. */
    private markDirty (): void {
        if (!this.dirty) {
            this.dirty = true
            this.rafId = requestAnimationFrame(() => this.renderFrame())
        }
    }

    /** Animation frame callback that clears the dirty flag and renders. */
    private renderFrame (): void {
        this.dirty = false
        this.rafId = null
        this.renderVisibleCells()
    }

    // ── Rendering ──────────────────────────────────────────────────

    /** Computes the visible range from the current scroll position and renders pool nodes. */
    private renderVisibleCells (): void {
        if (this.metadata == null || this.pool == null || this.gridWrap == null || this.scaffold == null) return

        const scrollTop = this.gridWrap.scrollTop
        const scrollLeft = this.gridWrap.scrollLeft
        const viewHeight = this.gridWrap.clientHeight
        const viewWidth = this.gridWrap.clientWidth

        this.cachedScrollTop = scrollTop
        this.cachedScrollLeft = scrollLeft

        this.viewportModel.update(scrollTop, scrollLeft, viewHeight, viewWidth, this.columnLayout, this.pool.poolRows, this.pool.poolCols)
        const range = this.viewportModel.getRenderedRange()
        const snapshot = this.selectionModel.snapshot(this.toMatlabRenderedWindow(range))

        this.domPool.render(
            this.pool, range, this.columnLayout,
            this.columnLabels, this.rowLabels,
            this.chunkCache, snapshot, this.viewportModel,
            scrollTop, scrollLeft, this.scaffold,
            this.varName
        )
        this.updateActiveDescendant(snapshot.active)
    }

    /**
     * Points aria-activedescendant at the active cell in the same pass that wrote the cells, so a screen
     * reader never sees a new active cell with stale selected state. Done on every render, not only on
     * selection changes: after a wheel scroll the active cell's pool node is reused, and the proxy then
     * carries the id, so the attribute always names an element that exists.
     * @param active - The active cell, or null for an empty variable.
     */
    private updateActiveDescendant (active: MatlabCellCoord | null): void {
        if (this.gridOuter == null) return
        if (active == null) {
            if (this.gridOuter.hasAttribute('aria-activedescendant')) this.gridOuter.removeAttribute('aria-activedescendant')
            return
        }
        const id = cellElementId(active)
        if (this.gridOuter.getAttribute('aria-activedescendant') !== id) {
            this.gridOuter.setAttribute('aria-activedescendant', id)
        }
    }

    /**
     * Converts ViewportModel's 0-based rendered range into the 1-based window the selection code uses.
     * This is the only place where selection code meets 0-based positions.
     * @param range - The rendered range from ViewportModel.
     * @returns The same window in 1-based MATLAB positions, with each axis's on-screen neighbours.
     */
    private toMatlabRenderedWindow (range: RenderedRange): MatlabRenderedWindow {
        const [numRows, numCols] = this.getGridDimensions()
        return {
            rows: this.toMatlabRenderedAxis(range.startRow, range.renderedRows, numRows),
            cols: this.toMatlabRenderedAxis(range.startCol, range.renderedCols, numCols)
        }
    }

    private toMatlabRenderedAxis (zeroBasedStart: number, count: number, length: number): MatlabRenderedAxis {
        const positions: number[] = []
        for (let i = 0; i < count; i++) {
            positions.push(zeroBasedStart + i + 1)
        }
        const first = zeroBasedStart + 1
        const last = zeroBasedStart + count
        return {
            positions,
            before: first > 1 ? first - 1 : null,
            after: last < length ? last + 1 : null
        }
    }

    // ── On-Demand Data Loading ──────────────────────────────────────

    /** Scroll event handler that pins headers, feeds the scroll engine, and schedules a render. */
    private readonly handleGridScroll = (): void => {
        if (this.gridWrap == null) return

        const newTop = this.gridWrap.scrollTop
        const newLeft = this.gridWrap.scrollLeft

        if (this.pool != null) {
            this.domPool.pinHeaders(this.pool, newTop, newLeft)
        }
        this.scrollEngine.handleScroll(newTop, newLeft)
        this.markDirty()
        if (this.metadata != null) this.viewStateManager?.scheduleSave(this.metadata)

        // Content moved under the pointer (wheel, auto-scroll): extend the drag to what is now under it
        if (this.selectionDrag?.passedThreshold === true) {
            this.autoScroller?.refreshFromLastPointer()
        }

        const verticalDelta = Math.abs(newTop - this.lastScrollTop)
        const horizontalDelta = Math.abs(newLeft - this.lastScrollLeft)
        if (verticalDelta > 0 || horizontalDelta > 0) {
            const scrollType: 'horizontal' | 'vertical' = horizontalDelta > verticalDelta ? 'horizontal' : 'vertical'
            this.postScrollTelemetry(scrollType)
        }
        this.lastScrollTop = newTop
        this.lastScrollLeft = newLeft
    }

    /**
     * Posts a debounced scroll telemetry message to the extension host.
     * Uses a 1-second timer so rapid scrolling produces at most one event per second.
     * @param scrollType - The dominant scroll direction.
     */
    private postScrollTelemetry (scrollType: 'horizontal' | 'vertical'): void {
        if (this.scrollTelemetryTimer != null) {
            clearTimeout(this.scrollTelemetryTimer)
        }
        this.scrollTelemetryTimer = setTimeout(() => {
            this.scrollTelemetryTimer = undefined
            this.api.postMessage({ type: 'scrolled', scrollType })
        }, 1000)
    }

    /** Reports the current viewport dimensions to the extension host for telemetry. */
    private reportViewportSize (): void {
        if (this.gridWrap == null) return
        this.api.postMessage({
            type: 'reportViewportSize',
            width: this.gridWrap.clientWidth,
            height: this.gridWrap.clientHeight
        })
    }

    /** Determines which data chunks are needed for the current viewport and requests them. */
    private requestVisibleChunks (): void {
        const visibleRange = this.computeVisibleRange()
        if (visibleRange == null) return

        this.chunkCache.clearStale(config.chunkTimeoutMs)

        const needed = this.chunkCache.getNeededChunks(visibleRange, this.viewportModel.getDimensions())

        for (const req of needed) {
            this.chunkCache.markPending(req.key)
            this.api.postMessage({
                type: 'requestPage',
                varName: this.varName,
                startRow: req.startRow,
                startCol: req.startCol
            })
        }
    }

    /**
     * Computes the viewport range whose chunks are requested. onDataStale keeps exactly these
     * chunks, so both must use this one computation or old values could survive without a re-fetch.
     * @returns The visible range, or null if there is no variable or grid yet.
     */
    private computeVisibleRange (): ViewportRange | null {
        if (this.metadata == null || this.gridWrap == null) return null
        return this.viewportModel.computeVisibleRangeFromScroll(this.gridWrap.scrollTop, this.gridWrap.scrollLeft, this.gridWrap.clientHeight, this.gridWrap.clientWidth, this.columnLayout)
    }

    // ── Grid Interaction ────────────────────────────────────────────

    /** Blur handler that switches the selection to its unfocused look. */
    private readonly handleGridBlur = (): void => {
        this.gridOuter?.classList.remove('vv-grid-focused')
    }

    /**
     * Focus handler that switches the selection to its focused look. Getting focus never changes the
     * selection: the grid already has an active cell from the moment it is built.
     */
    private readonly handleGridFocus = (): void => {
        this.gridOuter?.classList.add('vv-grid-focused')
    }

    // ── Pointer Input ───────────────────────────────────────────────

    /** Press on a cell. Presses elsewhere in the scroll area (padding, below the last row, scrollbars) do nothing. */
    private readonly handleCellPointerDown = (e: PointerEvent): void => {
        const cell = (e.target as HTMLElement).closest<HTMLElement>('.vv-cell')
        if (cell == null) return
        const row = Number(cell.dataset.row)
        const col = Number(cell.dataset.col)
        if (!Number.isInteger(row) || !Number.isInteger(col)) return
        this.pressSelectionTarget(e, { kind: 'cell', row, col }, 'both')
    }

    /** Press on a column header: a resize handle resizes and never selects; anything else selects the column. */
    private readonly handleColHeaderPointerDown = (e: PointerEvent): void => {
        const target = e.target as HTMLElement
        const handle = target.closest<HTMLElement>('.vv-col-resize-handle')
        if (handle != null) {
            this.startColumnResize(e, handle)
            return
        }
        const header = target.closest<HTMLElement>('.vv-col-header')
        if (header == null) return
        const col = Number(header.dataset.col)
        if (!Number.isInteger(col)) return
        const firstVisibleRow = this.viewportModel.getVisibleRange().startRow + 1
        this.pressSelectionTarget(e, { kind: 'colHeader', col, firstVisibleRow }, 'cols')
    }

    /** Press on a row header: selects the whole row. */
    private readonly handleRowHeaderPointerDown = (e: PointerEvent): void => {
        const header = (e.target as HTMLElement).closest<HTMLElement>('.vv-row-header')
        if (header == null) return
        const row = Number(header.dataset.row)
        if (!Number.isInteger(row)) return
        const firstVisibleCol = this.viewportModel.getVisibleRange().startCol + 1
        this.pressSelectionTarget(e, { kind: 'rowHeader', row, firstVisibleCol }, 'rows')
    }

    /** Press on the top-left corner: select all. It never starts a drag. */
    private readonly handleCornerPointerDown = (e: PointerEvent): void => {
        if (this.dragSession != null || this.selectionModel.getActive() == null) return
        if (this.selectionInput.classifyPress(e.button, this.modifiersOf(e)) !== 'primary') return
        this.claimPress(e)
        const before = this.selectionMoment()
        this.selectionInput.pressCorner()
        this.onSelectionChanged()
        this.announcePointerChange(before)
    }

    /**
     * Shared press path for cells and headers: right-click acts at once and never drags; a primary
     * press starts the gesture, and a drag session that turns it into a drag once the pointer moves.
     */
    private pressSelectionTarget (e: PointerEvent, target: GestureTarget, axes: DragAxes): void {
        if (this.dragSession != null || this.selectionModel.getActive() == null) return
        const mods = this.modifiersOf(e)
        const kind = this.selectionInput.classifyPress(e.button, mods)
        if (kind === 'ignored') return
        this.claimPress(e)
        const before = this.selectionMoment()

        if (kind === 'secondary') {
            this.selectionInput.pressSecondary(target)
            this.onSelectionChanged()
            this.announcePointerChange(before)
            return
        }

        this.selectionInput.pressPrimary(target, mods)
        this.onSelectionChanged()
        if (this.gridOuter == null) return
        const pressed = this.selectionModel.getActive()
        this.selectionDrag = {
            target,
            axes,
            before,
            startX: e.clientX,
            startY: e.clientY,
            passedThreshold: false,
            lastRow: pressed?.row ?? 0,
            lastCol: pressed?.col ?? 0
        }
        // Capture goes on gridOuter, which outlives pool reallocation and rebuilds, whatever was pressed
        this.dragSession = new PointerDragSession(this.gridOuter, e.pointerId, {
            onMove: this.handleSelectionDragMove,
            onEnd: this.handleSelectionDragEnd
        })
    }

    /**
     * Blocks the browser's text selection and focus handling for the press, then focuses the grid
     * explicitly, since preventing the default also stops the browser from focusing it.
     */
    private claimPress (e: PointerEvent): void {
        e.preventDefault()
        if (this.gridOuter != null && document.activeElement !== this.gridOuter) {
            this.gridOuter.focus({ preventScroll: true })
        }
    }

    private modifiersOf (e: MouseEvent): ModifierState {
        return { shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey }
    }

    /** Selection drag move: waits for the drag threshold, then hit-tests and starts auto-scroll tracking. */
    private readonly handleSelectionDragMove = (clientX: number, clientY: number): void => {
        const drag = this.selectionDrag
        if (drag == null) return
        if (!drag.passedThreshold) {
            if (Math.hypot(clientX - drag.startX, clientY - drag.startY) <= DRAG_THRESHOLD_PX) return
            drag.passedThreshold = true
            this.autoScroller?.start(drag.axes, clientX, clientY)
        } else {
            this.autoScroller?.updatePointer(clientX, clientY)
        }
        this.extendSelectionDragTo(clientX, clientY)
    }

    /**
     * Moves the gesture to the cell under a client point. High-polling mice send many moves per frame,
     * most within the cell already under the pointer, so those return before any model work.
     */
    private extendSelectionDragTo (clientX: number, clientY: number): void {
        const drag = this.selectionDrag
        if (drag == null || this.gridWrap == null) return
        const rect = this.gridWrap.getBoundingClientRect()
        const hit = this.viewportModel.cellAtContentPoint(
            clientX - rect.left + this.gridWrap.scrollLeft,
            clientY - rect.top + this.gridWrap.scrollTop,
            this.columnLayout
        )
        if (hit.row === drag.lastRow && hit.col === drag.lastCol) return
        drag.lastRow = hit.row
        drag.lastCol = hit.col
        const versionBefore = this.selectionModel.getVersion()
        this.selectionModel.moveGestureTo(hit.row, hit.col)
        if (this.selectionModel.getVersion() !== versionBefore) {
            this.onSelectionChanged()
        }
    }

    /**
     * Selection drag end. A press that never became a drag scrolls a partly visible item fully into view
     * now, on release: scrolling while the button was down would have moved content under the pointer.
     */
    private readonly handleSelectionDragEnd = (): void => {
        const drag = this.selectionDrag
        this.selectionDrag = null
        this.dragSession = null
        this.autoScroller?.stop()
        this.selectionModel.endGesture()
        if (drag == null) return
        // A drag is announced once, on release, not on every move
        this.announcePointerChange(drag.before)
        if (drag.passedThreshold) return
        switch (drag.target.kind) {
            case 'cell':
                this.scrollCellIntoView(drag.target.row, drag.target.col)
                break
            case 'rowHeader':
                this.scrollRowIntoView(drag.target.row)
                break
            case 'colHeader':
                this.scrollColIntoView(drag.target.col)
                break
        }
    }

    /**
     * Ends any running drag, keeping its result, without the release-time scroll a click gets. Used when
     * the grid is rebuilt or disposed under a drag.
     */
    private cancelPointerDrag (): void {
        const session = this.dragSession
        if (session == null) return
        this.selectionDrag = null
        session.end()
    }

    /** Keydown handler that delegates selection keys to SelectionInput and scrolls the active cell into view. */
    private readonly handleKeydown = (e: KeyboardEvent): void => {
        const currentCell = this.selectionModel.getActive()
        if (currentCell == null) return
        if (this.metadata == null) return

        // Ctrl/Cmd+C is deliberately not handled here. Its default action fires the copy event, which
        // handleCopyEvent takes; preventing the default or stopping it here would lose that copy.

        // Esc cancels this panel's running copy. With no copy running it isn't handled, so it still
        // reaches VS Code
        if (e.key === 'Escape' && this.copyRunning) {
            e.preventDefault()
            e.stopPropagation()
            this.api.postMessage({ type: 'cancelCopy', varName: this.varName })
            return
        }

        // Ctrl+G is the literal Ctrl key on every platform: on macOS Cmd+G keeps meaning Find Next.
        // Handled here rather than in SelectionInput because it posts a message instead of changing the model
        if (e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'g') {
            e.preventDefault()
            e.stopPropagation()
            // Not in the middle of a drag: the gesture would be left half done under a modal box
            if (!this.selectionModel.isGestureActive()) this.openSelectByIndex()
            return
        }

        if (e.key === 'Tab') {
            e.preventDefault()
            return
        }

        const versionBefore = this.selectionModel.getVersion()
        const before = this.selectionMoment()
        const mods = { shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey }
        const result = this.selectionInput.handleKey(e.key, mods, this.getGridDimensions())
        if (!result.handled) return

        // VS Code's webview host forwards every keydown that reaches the window to the workbench, whether
        // or not its default was prevented, so a handled key must stop here or a VS Code shortcut with no
        // focus condition would also run. Unhandled keys (F6, Ctrl+Shift+P) still propagate
        e.preventDefault()
        e.stopPropagation()
        if (this.selectionModel.getVersion() !== versionBefore) {
            this.onSelectionChanged()
            this.announceKeyboardChange(before)
        }
        if (result.scrollTo != null) {
            this.scrollCellIntoView(result.scrollTo.row, result.scrollTo.col)
        }
    }

    // ── Copy ────────────────────────────────────────────────────────

    /**
     * The copy event, from Ctrl/Cmd+C or Edit → Copy. Only taken while focus is in the grid, so copying
     * text elsewhere in the webview (the banner, for example) keeps working. The default is prevented so
     * the browser doesn't also copy whatever DOM text is selected.
     */
    private readonly handleCopyEvent = (e: Event): void => {
        if (this.gridOuter == null || !this.gridOuter.contains(document.activeElement)) return
        e.preventDefault()
        this.copySelection()
    }

    /**
     * Every copy of data goes through here: the copy event and the context menu's Copy. A single
     * criteria check decides what happens; this method only gathers its inputs and carries
     * out the outcome. The host writes the clipboard on every path.
     */
    private copySelection (): void {
        if (this.metadata == null || this.selectionModel.getActive() == null) return
        const rows = this.selectionModel.getRows()
        const cols = this.selectionModel.getCols()
        // An empty selection copies nothing, even though there is an active cell
        if (rows.isEmpty() || cols.isEmpty()) {
            this.announceNothingToCopy()
            return
        }

        const [numRows, numCols] = this.getGridDimensions()
        const selection: ResolvedCopySelection = { varName: this.varName, numRows, numCols, rows: rows.getIntervals(), cols: cols.getIntervals() }
        const loaded = readLoadedSelection(selection, this.chunkCache, CACHE_CAPACITY_CELLS)
        // The webview doesn't know the host's line ending, so it measures with the longer one
        const chars = loaded != null ? measureTsv(loaded, WORST_CASE_EOL_LENGTH) : estimateCopyChars(selection, this.chunkCache, WORST_CASE_EOL_LENGTH)
        const path = chooseCopyPath({ cells: rows.count() * cols.count(), fullyCached: loaded != null, chars, matlab: this.matlabAvailability })
        const summary = this.copySummary()

        switch (path.kind) {
            case 'nothing':
                this.announceNothingToCopy()
                return
            case 'instant':
                if (loaded != null) this.api.postMessage({ type: 'copyCells', varName: this.varName, rows: loaded, summary })
                return
            case 'tooLarge':
            case 'unavailable':
                this.api.postMessage({ type: 'copyRefused', varName: this.varName, reason: path.kind, estimatedChars: chars, expression: this.selectionExpression(), summary })
                return
            case 'sliced':
                this.copyRunning = true
                this.api.postMessage({ type: 'startCopy', varName: this.varName, selection, estimatedChars: chars, progress: path.progress, summary })
        }
    }

    /** Copy as Expression from the context menu: instant at any size, and never asks MATLAB for data. */
    private copyExpression (): void {
        if (this.metadata == null || this.selectionModel.getActive() == null) return
        if (this.selectionModel.getRows().isEmpty() || this.selectionModel.getCols().isEmpty()) {
            this.announceNothingToCopy()
            return
        }
        this.api.postMessage({ type: 'copyExpression', varName: this.varName, expression: this.selectionExpression() })
    }

    /** Translated at call time, not in a module constant, because the bundle is configured only after this module loads. */
    private announceNothingToCopy (): void {
        this.announcer?.announceNow(l10n.t('Nothing to copy'))
    }

    private selectionExpression (): string {
        return formatFullExpression(this.varName, this.selectionModel.getRows(), this.selectionModel.getCols())
    }

    /** What the host needs to word this copy's messages. */
    private copySummary (): CopySummary {
        const rows = this.selectionModel.getRows()
        const cols = this.selectionModel.getCols()
        const kind = this.variableKind()
        return {
            rows: rows.count(),
            cols: cols.count(),
            entire: rows.isAll() && cols.isAll(),
            kind,
            description: formatSelectionDescription(rows, cols, kind)
        }
    }

    // ── Context menu ────────────────────────────────────────────────

    /** Menu Copy is the same copy as Ctrl+C, so both give the same result and the same messages. */
    private onMenuCopy (): void {
        this.copySelection()
    }

    /**
     * Menu Select All is the same as Ctrl+A. It is announced at once, like the corner click, because a
     * menu choice has no held key to wait for.
     */
    private onMenuSelectAll (): void {
        if (this.selectionModel.getActive() == null || this.metadata == null) return
        if (this.selectionModel.isGestureActive()) return
        const versionBefore = this.selectionModel.getVersion()
        const before = this.selectionMoment()
        this.selectionModel.selectAllCells()
        if (this.selectionModel.getVersion() === versionBefore) return
        this.onSelectionChanged()
        this.announcePointerChange(before)
    }

    // ── Select by index ────────────────────────────────────────────

    private readonly handleStatusClick = (): void => {
        this.openSelectByIndex()
    }

    /**
     * Asks the extension host to open the select-by-index box, pre-filled with the current selection as
     * the full, uncut expression, so the user edits it to add or remove. With nothing selected it is
     * pre-filled with the active cell.
     */
    private openSelectByIndex (): void {
        const active = this.selectionModel.getActive()
        if (active == null || this.metadata == null) return
        const [numRows, numCols] = this.getGridDimensions()
        const initialValue = this.selectionModel.isEmpty()
            ? `${this.varName}(${active.row},${active.col})`
            : formatFullExpression(this.varName, this.selectionModel.getRows(), this.selectionModel.getCols())
        this.api.postMessage({ type: 'openSelectByIndex', varName: this.varName, initialValue, numRows, numCols })
    }

    /**
     * Applies an accepted expression. It is parsed again here, against the current size and name, because
     * the variable may have changed or been renamed while the box was open.
     * @param text - The text the user accepted.
     */
    private onSelectByIndexAccepted (text: string): void {
        const [numRows, numCols] = this.getGridDimensions()
        const result = parseSelectionExpression(text, this.varName, numRows, numCols)
        if (!result.ok) {
            this.announcer?.announceNow(`Selection no longer fits ${this.varName}`)
            return
        }
        this.selectionModel.selectByExpression(result.rows, result.cols)
        this.onSelectionChanged()
        const active = this.selectionModel.getActive()
        if (active != null) this.scrollCellIntoView(active.row, active.col)
        this.gridOuter?.focus({ preventScroll: true })
        // After the delay, so it follows what the screen reader says as focus comes back from the box.
        // A single cell needs nothing: its label is read when focus returns
        if (!this.selectionModel.isSingleCell()) {
            this.announcer?.announceAfterDelay(
                formatSpokenSelection(this.selectionText(), this.variableKind(), this.selectionModel.getLastAction())
            )
        }
    }

    // ── Announcements ───────────────────────────────────────────────

    /** What the selection looked like before a user action, to decide afterwards whether to announce. */
    private selectionMoment (): SelectionMoment {
        const rows = this.selectionModel.getRows()
        const cols = this.selectionModel.getCols()
        return {
            expression: formatFullExpression('', rows, cols),
            empty: this.selectionModel.isEmpty(),
            active: this.selectionModel.getActive()
        }
    }

    /** Keyboard changes: the summary waits for the key to settle, so a held key gives one announcement. */
    private announceKeyboardChange (before: SelectionMoment): void {
        const announcement = this.selectionAnnouncement(before)
        if (announcement.kind === 'urgent') this.announcer?.announceNow(announcement.text)
        if (announcement.kind === 'selection') this.announcer?.announceAfterDelay(announcement.text)
    }

    /** Pointer changes: announced once, when the button is released (or at once for a press with no drag). */
    private announcePointerChange (before: SelectionMoment): void {
        const announcement = this.selectionAnnouncement(before)
        if (announcement.kind !== 'none') this.announcer?.announceNow(announcement.text)
    }

    /**
     * The 9.3 rules. Focus changes already make the screen reader read the active cell's label (row,
     * column, value, and "selected" from aria-selected), so a change is announced only when focus alone
     * doesn't tell it: a multi-cell selection, a change that leaves the active cell where it was, or a
     * selection that became empty.
     */
    private selectionAnnouncement (before: SelectionMoment): Announcement {
        const after = this.selectionMoment()
        if (after.expression === before.expression && after.empty === before.empty) return { kind: 'none' }
        if (after.empty) {
            return before.empty ? { kind: 'none' } : { kind: 'urgent', text: NO_CELLS_SELECTED }
        }
        const active = after.active
        if (this.selectionModel.isSingleCell()) {
            if (active == null || !sameCell(before.active, active)) return { kind: 'none' }
            return { kind: 'selection', text: this.cellLabelText(active) }
        }
        return {
            kind: 'selection',
            text: formatSpokenSelection(this.selectionText(), this.variableKind(), this.selectionModel.getLastAction())
        }
    }

    /** The active cell's own label, so the announcement matches what the screen reader reads on focus. */
    private cellLabelText (active: MatlabCellCoord): string {
        const element = this.container?.querySelector(`[id="${cellElementId(active)}"]`)
        const label = element?.getAttribute('aria-label')
        if (label != null && label !== '') return label
        return formatCellLabel(this.varName, active, this.loadedCellText(active))
    }

    private selectionText (): SelectionText {
        return {
            varName: this.varName,
            rows: this.selectionModel.getRows(),
            cols: this.selectionModel.getCols(),
            anchor: this.selectionModel.getAnchor(),
            active: this.selectionModel.getActive()
        }
    }

    private variableKind (): VariableKind {
        return this.metadata?.dataType === 'table' ? 'table' : 'array'
    }

    /**
     * The one routine every selection change goes through: schedules a render for the next frame (which
     * also updates aria-activedescendant), updates the status bar and saves. Rendering in the next frame,
     * not straight away, means a keyboard move that also scrolls renders once, and a drag renders at most
     * once per frame.
     */
    private onSelectionChanged (): void {
        this.markDirty()
        this.updateStatusBar()
        if (this.metadata != null) this.viewStateManager?.scheduleSave(this.metadata)
    }

    /**
     * Scrolls the grid viewport so that the specified cell is fully visible.
     * @param row - 1-based row index.
     * @param col - 1-based column index.
     */
    private scrollCellIntoView (row: number, col: number): void {
        this.scrollRowIntoView(row)
        this.scrollColIntoView(col)
    }

    /**
     * Scrolls vertically only, so the row is fully visible. A row header click uses this alone.
     * @param row - 1-based row index.
     */
    private scrollRowIntoView (row: number): void {
        if (this.gridWrap == null) return
        const cellTop = this.viewportModel.rowTop(row)
        if (cellTop < this.gridWrap.scrollTop) {
            this.gridWrap.scrollTop = cellTop
        } else if (cellTop + config.rowHeight > this.gridWrap.scrollTop + this.gridWrap.clientHeight) {
            this.gridWrap.scrollTop = cellTop + config.rowHeight - this.gridWrap.clientHeight
        }
    }

    /**
     * Scrolls horizontally only, so the column is fully visible. A column header click uses this alone.
     * @param col - 1-based column index.
     */
    private scrollColIntoView (col: number): void {
        if (this.gridWrap == null) return
        const cellLeft = this.columnLayout.getOffset(col - 1)
        const colWidth = this.columnLayout.getWidth(col - 1)
        if (cellLeft < this.gridWrap.scrollLeft) {
            this.gridWrap.scrollLeft = cellLeft
        } else if (cellLeft + colWidth > this.gridWrap.scrollLeft + this.gridWrap.clientWidth) {
            this.gridWrap.scrollLeft = cellLeft + colWidth - this.gridWrap.clientWidth
        }
    }

    /**
     * Shows the selection as an indexing expression, size first, or the active cell's value when
     * it is the whole selection. The text is rebuilt only when the selection, the variable name or the
     * shown value changes, so a selection with hundreds of ranges isn't re-formatted on every scroll frame.
     */
    private updateStatusBar (): void {
        if (this.statusText == null) return

        const active = this.selectionModel.getActive()
        const value = active != null ? this.loadedCellText(active) : null
        const key = `${this.selectionModel.getVersion()}|${this.varName}|${this.metadata == null ? 'none' : 'data'}|${value ?? '\u0000'}`
        if (key === this.lastStatusKey) return
        this.lastStatusKey = key

        this.statusText.classList.remove('vv-error')
        const text = this.metadata == null ? '' : formatStatusText(this.selectionText(), value)
        // Nothing selected while there is data: show how to select instead of a blank button
        const showHint = text === '' && active != null
        this.statusText.classList.toggle('vv-status-placeholder', showHint)
        this.statusText.textContent = showHint ? selectByIndexHint() : text
    }

    // ── Column Resize ───────────────────────────────────────────────

    /**
     * Primary-button press on a column resize handle: starts a resize drag on the shared drag session,
     * so a release outside the window can no longer leave the resize stuck. A second quick press on the
     * same handle fits the column to its content instead. Never changes the selection.
     */
    private startColumnResize (e: PointerEvent, handle: HTMLElement): void {
        e.stopPropagation()
        if (e.button !== 0 || this.dragSession != null || this.gridOuter == null) return
        const dataCol = this.headerDataCol(handle)
        if (dataCol == null) return
        e.preventDefault()

        const now = Date.now()
        const last = this.lastResizePress
        if (last != null && last.dataCol === dataCol && now - last.time <= RESIZE_DOUBLE_PRESS_MS) {
            this.lastResizePress = null
            this.fitColumnToContent(dataCol)
            return
        }
        this.lastResizePress = { dataCol, time: now }

        this.resizeModel.beginDrag(dataCol, e.clientX, this.columnLayout.getWidth(dataCol))
        this.gridOuter.classList.add('vv-col-resize-active')
        this.dragSession = new PointerDragSession(this.gridOuter, e.pointerId, {
            onMove: this.handleResizeMove,
            onEnd: this.handleResizeEnd
        })
    }

    /** Resize drag move: updates the width and keeps the handle visible. */
    private readonly handleResizeMove = (clientX: number): void => {
        const drag = this.resizeModel.getDrag()
        if (drag == null) return
        // A press that became a drag is not the first half of a double-click. The same threshold as
        // cell drags, so a slight wobble during a double-click still counts
        if (Math.abs(clientX - drag.startX) > DRAG_THRESHOLD_PX) this.lastResizePress = null

        const newWidth = this.resizeModel.computeNewWidth(clientX, this.columnLayout.getMinWidth())
        this.columnLayout.setWidth(drag.colIndex, newWidth)
        if (this.scaffold != null) {
            this.domPool.updateSpacerWidth(this.scaffold, this.columnLayout)
        }
        this.scrollToExposeResizeEdge(drag.colIndex)
        this.markDirty()
    }

    /**
     * Scrolls the grid horizontally if the right edge of the column being resized
     * exceeds the visible area, keeping the resize handle visible during drag.
     * @param colIndex - 0-based index of the column being resized.
     */
    private scrollToExposeResizeEdge (colIndex: number): void {
        if (this.gridWrap == null) return
        const colRightEdge = this.columnLayout.getOffset(colIndex) + this.columnLayout.getWidth(colIndex)
        const visibleContentRight = this.gridWrap.scrollLeft + this.gridWrap.clientWidth
        if (colRightEdge > visibleContentRight) {
            this.gridWrap.scrollLeft = colRightEdge - this.gridWrap.clientWidth + config.scrollPadding
        }
    }

    /** Resize drag end, however it ended: saves the width. */
    private readonly handleResizeEnd = (): void => {
        this.dragSession = null
        this.resizeModel.endDrag()
        if (this.metadata != null) this.viewStateManager?.scheduleSave(this.metadata)
        this.gridOuter?.classList.remove('vv-col-resize-active')
    }

    /**
     * Fits a column to the widest of its rendered cells and its header, and saves the width.
     * @param dataCol - 0-based data column index.
     */
    private fitColumnToContent (dataCol: number): void {
        if (this.pool == null) return
        const poolCol = dataCol - this.viewportModel.getRenderedRange().startCol
        if (poolCol < 0 || poolCol >= this.pool.poolCols) return
        const fitWidth = this.measureColumnContentWidth(dataCol, poolCol)

        this.columnLayout.setWidth(dataCol, fitWidth)
        if (this.scaffold != null) {
            this.domPool.updateSpacerWidth(this.scaffold, this.columnLayout)
        }
        if (this.metadata != null) this.viewStateManager?.scheduleSave(this.metadata)
        this.markDirty()
    }

    /**
     * The 0-based data column of the header that holds a resize handle, read from its data-col.
     * @returns The column index, or null if the handle isn't in a rendered header.
     */
    private headerDataCol (handle: HTMLElement): number | null {
        const header = handle.closest<HTMLElement>('.vv-col-header')
        const col = Number(header?.dataset.col)
        return Number.isInteger(col) && col >= 1 ? col - 1 : null
    }

    /**
     * Measures the maximum content width across all rendered cells in a column,
     * used for auto-fit on double-click.
     * @param dataCol - 0-based data column index (for bounds reference).
     * @param poolCol - Index into the pool's column array for the rendered cells.
     * @returns The computed fit width in pixels, floored at minimum column width.
     */
    private measureColumnContentWidth (dataCol: number, poolCol: number): number {
        if (this.pool == null) return config.minColWidth

        const { renderedRows } = this.viewportModel.getRenderedRange()
        let maxWidth = config.minColWidth

        for (let ri = 0; ri < renderedRows; ri++) {
            const cell = this.pool.cells[ri][poolCol]
            const text = cell.textContent ?? ''
            const textWidth = text.length * config.charWidth + config.headerPadding
            if (textWidth > maxWidth) maxWidth = textWidth
        }

        const headerText = this.pool.colHeaderLabels[poolCol]?.textContent ?? ''
        const headerWidth = headerText.length * config.charWidth + config.headerPadding
        if (headerWidth > maxWidth) maxWidth = headerWidth

        return maxWidth
    }

    // ── Utilities ───────────────────────────────────────────────────

    /**
     * A cell's text as the grid shows it, the same text copy uses, so what is shown and what is copied never differ.
     * @param cell - 1-based cell.
     * @returns The text, or null if the cell isn't loaded.
     */
    private loadedCellText (cell: MatlabCellCoord): string | null {
        const raw = this.chunkCache.get(cell.row - 1, cell.col - 1)
        return raw == null ? null : cellDisplayText(raw)
    }

    /**
     * Extracts the grid dimensions from the current variable metadata.
     * @returns A [rows, cols] tuple, defaulting to [0, 0] if metadata is unavailable.
     */
    private getGridDimensions (): [number, number] {
        if (this.metadata == null) return [0, 0]
        const numRows = this.metadata.size[0] ?? 0
        const numCols = this.metadata.size[1] ?? 1
        return [numRows, numCols]
    }

    /**
     * Clears the chunk cache and the ARIA active descendant, whose pool cell is about to be destroyed.
     * The selection is not cleared here; rebuildGrid decides what happens to it.
     */
    private clearLoadedData (): void {
        this.chunkCache.clear()
        if (this.gridOuter != null) {
            this.gridOuter.removeAttribute('aria-activedescendant')
        }
        this.updateStatusBar()
    }
}
