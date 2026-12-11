// Copyright 2026 The MathWorks, Inc.

import { GridConfig } from './GridConfig'
import { ColumnLayout } from './ColumnLayout'
import { RenderedRange, ViewportModel } from './ViewportModel'
import { ChunkCache } from './ChunkCache'
import { SelectionSnapshot } from './GridSelectionModel'
import { MatlabCellCoord, VariableColumns, VariableRows } from '../types'
import { cellDisplayText } from '../copy/CellText'

/** References to the top-level structural DOM elements that form the grid layout. */
export interface GridScaffold {
    readonly gridWrap: HTMLElement
    readonly viewport: HTMLElement
    readonly colHeaderBar: HTMLElement
    readonly rowHeaderCol: HTMLElement
    readonly corner: HTMLElement
    readonly spacer: HTMLElement
    readonly gridOuter: HTMLElement
    /**
     * Stand-in for the active cell while it is outside the rendered window, so aria-activedescendant
     * always names an element that exists. Lives in gridWrap, outside the pool, so pool reallocation keeps it.
     */
    readonly activeProxyRow: HTMLElement
    readonly activeProxyCell: HTMLElement
}

/** DOM id shared by the active cell's pool node and the proxy; only one of them carries it at a time. */
export function cellElementId (cell: MatlabCellCoord): string {
    return `vv-cell-r${cell.row}-c${cell.col}`
}

/** The pre-allocated pool of reusable DOM nodes for the virtual-scrolling grid. */
export interface CellPool {
    /** Number of row nodes in the pool. */
    readonly poolRows: number
    /** Number of cell nodes per row in the pool. */
    readonly poolCols: number
    /** Pre-allocated row container divs. */
    readonly rowDivs: HTMLDivElement[]
    /** 2-D array of pre-allocated cell divs, indexed by [poolRow][poolCol]. */
    readonly cells: HTMLDivElement[][]
    /** Pre-allocated column header divs. */
    readonly colHeaders: HTMLDivElement[]
    /** Span elements inside each column header for label text. */
    readonly colHeaderLabels: HTMLSpanElement[]
    /** Pre-allocated row header divs. */
    readonly rowHeaders: HTMLDivElement[]
    /** Container div holding all column header nodes. */
    readonly colHeaderContainer: HTMLDivElement
    /** Container div holding all row header nodes. */
    readonly rowHeaderContainer: HTMLDivElement
}

/**
 * Creates and manages the pre-allocated DOM node pool for the virtual-scrolling grid.
 * On each render pass, pool nodes are recycled by updating their attributes, classes,
 * and text content in place rather than creating or destroying DOM elements.
 */
export class GridDomPool {
    private lastViewportLeft: number = 0
    private lastViewportTop: number = 0

    constructor (private readonly config: GridConfig) {}

    /**
     * Initializes the structural scaffold of the grid: clears existing content, sets ARIA
     * grid attributes, applies CSS custom properties, and creates the spacer and viewport elements.
     * @param gridOuter - The outermost grid container element.
     * @param gridWrap - The scrollable wrapper element.
     * @param colHeaderBar - Container for column headers.
     * @param rowHeaderCol - Container for row headers.
     * @param corner - The top-left corner element.
     * @param numRows - Total number of data rows in the variable.
     * @param numCols - Total number of data columns in the variable.
     * @param columnLayout - The current column layout for computing total width.
     * @param dataType - The MATLAB data type, stored as a data attribute for CSS targeting.
     * @returns The initialized scaffold containing references to all structural elements.
     */
    createScaffold (gridOuter: HTMLElement, gridWrap: HTMLElement, colHeaderBar: HTMLElement, rowHeaderCol: HTMLElement, corner: HTMLElement, numRows: number, numCols: number, columnLayout: ColumnLayout, dataType: string): GridScaffold {
        const totalHeight = numRows * this.config.rowHeight
        const totalWidth = columnLayout.getTotalWidth() + this.config.scrollPadding

        gridWrap.innerHTML = ''
        gridOuter.dataset.dtype = dataType
        gridOuter.setAttribute('role', 'grid')
        gridOuter.setAttribute('aria-multiselectable', 'true')
        gridOuter.setAttribute('aria-rowcount', String(numRows))
        gridOuter.setAttribute('aria-colcount', String(numCols))

        gridOuter.style.setProperty('--vv-row-header-width', `${this.config.rowHeaderWidth}px`)
        gridOuter.style.setProperty('--vv-col-header-height', `${this.config.colHeaderHeight}px`)
        gridOuter.style.setProperty('--vv-row-height', `${this.config.rowHeight}px`)
        gridOuter.style.setProperty('--vv-row-height-inner', `${this.config.rowHeight - 2}px`)
        gridOuter.style.setProperty('--vv-col-header-height-inner', `${this.config.colHeaderHeight - 2}px`)
        // The spacer's loading-placeholder background tiles at this width so it lines up with default-width columns
        gridOuter.style.setProperty('--vv-min-col-width', `${this.config.minColWidth}px`)
        // The spacer is wider than the data by this padding; CSS clips the placeholder so it stops at the last column
        gridOuter.style.setProperty('--vv-scroll-padding', `${this.config.scrollPadding}px`)

        const spacer = document.createElement('div')
        spacer.className = 'vv-spacer'
        spacer.style.width = `${totalWidth}px`
        spacer.style.height = `${totalHeight}px`

        const viewport = document.createElement('div')
        viewport.className = 'vv-viewport'
        viewport.setAttribute('role', 'rowgroup')

        const activeProxyRow = document.createElement('div')
        activeProxyRow.className = 'vv-active-proxy-row'
        activeProxyRow.setAttribute('role', 'row')
        activeProxyRow.hidden = true
        const activeProxyCell = document.createElement('div')
        activeProxyCell.className = 'vv-active-proxy'
        activeProxyCell.setAttribute('role', 'gridcell')
        activeProxyRow.appendChild(activeProxyCell)

        gridWrap.appendChild(spacer)
        gridWrap.appendChild(viewport)
        gridWrap.appendChild(activeProxyRow)

        colHeaderBar.innerHTML = ''
        colHeaderBar.setAttribute('role', 'rowgroup')

        rowHeaderCol.innerHTML = ''
        rowHeaderCol.setAttribute('role', 'rowgroup')

        return { gridOuter, gridWrap, viewport, colHeaderBar, rowHeaderCol, corner, spacer, activeProxyRow, activeProxyCell }
    }

    /**
     * Allocates the DOM node pool sized for the current viewport, including overscan.
     * Creates row divs, cell divs, column headers (with resize handles), and row headers.
     * @param scaffold - The grid scaffold to append pool nodes into.
     * @param viewHeight - Current viewport height in pixels, used to size the row pool.
     * @param viewWidth - Current viewport width in pixels, used to size the column pool.
     * @returns The allocated cell pool containing all pre-created DOM nodes.
     */
    allocate (scaffold: GridScaffold, viewHeight: number, viewWidth: number): CellPool {
        const visibleRows = Math.ceil(viewHeight / this.config.rowHeight) + 1
        const visibleCols = Math.ceil(viewWidth / this.config.minColWidth) + 1

        const poolRows = visibleRows + 2 * this.config.overscanRows
        const poolCols = visibleCols + 2 * this.config.overscanCols

        const rowDivs: HTMLDivElement[] = []
        const cells: HTMLDivElement[][] = []

        for (let r = 0; r < poolRows; r++) {
            const rowDiv = document.createElement('div')
            rowDiv.className = 'vv-pool-row'
            rowDiv.setAttribute('role', 'row')
            rowDiv.style.top = `${r * this.config.rowHeight}px`

            const rowCells: HTMLDivElement[] = []
            for (let c = 0; c < poolCols; c++) {
                const cell = document.createElement('div')
                cell.className = 'vv-pool-cell'
                cell.setAttribute('role', 'gridcell')
                rowDiv.appendChild(cell)
                rowCells.push(cell)
            }

            scaffold.viewport.appendChild(rowDiv)
            rowDivs.push(rowDiv)
            cells.push(rowCells)
        }

        const colHeaderContainer = document.createElement('div')
        colHeaderContainer.className = 'vv-col-header-container'
        colHeaderContainer.setAttribute('role', 'row')
        scaffold.colHeaderBar.appendChild(colHeaderContainer)

        const colHeaders: HTMLDivElement[] = []
        const colHeaderLabels: HTMLSpanElement[] = []
        for (let c = 0; c < poolCols; c++) {
            const header = document.createElement('div')
            header.className = 'vv-pool-col-header'
            header.setAttribute('role', 'columnheader')

            const label = document.createElement('span')
            header.appendChild(label)

            const handle = document.createElement('div')
            handle.className = 'vv-col-resize-handle'
            header.appendChild(handle)

            colHeaderContainer.appendChild(header)
            colHeaders.push(header)
            colHeaderLabels.push(label)
        }

        const rowHeaderContainer = document.createElement('div')
        rowHeaderContainer.setAttribute('role', 'row')
        scaffold.rowHeaderCol.appendChild(rowHeaderContainer)

        const rowHeaders: HTMLDivElement[] = []
        for (let r = 0; r < poolRows; r++) {
            const header = document.createElement('div')
            header.className = 'vv-pool-row-header'
            header.setAttribute('role', 'rowheader')
            rowHeaderContainer.appendChild(header)
            rowHeaders.push(header)
        }

        return { poolRows, poolCols, rowDivs, cells, colHeaders, colHeaderLabels, rowHeaders, colHeaderContainer, rowHeaderContainer }
    }

    /**
     * Reassigns all pool nodes to their current data coordinates and selection state. Class, id, ARIA
     * and width are written only when they change, as text and labels already were: during a drag only
     * the cells whose state changed are touched, which keeps style recalculation small and stops screen
     * readers receiving an attribute change for every pooled cell on every frame.
     * @param pool - The pre-allocated DOM node pool.
     * @param range - The rendered range specifying which rows/cols to display.
     * @param columnLayout - Current column widths and offsets.
     * @param columns - Column label metadata, or null if none.
     * @param rows - Row label metadata, or null if none.
     * @param chunkCache - The data cache to read cell values from.
     * @param selection - This frame's selection snapshot; entries line up with the rendered range.
     * @param viewportModel - Converts rows to content offsets, for placing the active-cell proxy.
     * @param scrollTop - Current vertical scroll offset for header positioning.
     * @param scrollLeft - Current horizontal scroll offset for header positioning.
     * @param scaffold - The grid scaffold for positioning the viewport element.
     * @param varName - Variable name used in cell labels.
     */
    render (
        pool: CellPool,
        range: RenderedRange,
        columnLayout: ColumnLayout,
        columns: VariableColumns | null,
        rows: VariableRows | null,
        chunkCache: ChunkCache,
        selection: SelectionSnapshot,
        viewportModel: ViewportModel,
        scrollTop: number,
        scrollLeft: number,
        scaffold: GridScaffold,
        varName: string
    ): void {
        const { startRow, startCol, renderedRows, renderedCols } = range

        const viewportLeft = columnLayout.getOffset(startCol)
        const viewportTop = startRow * this.config.rowHeight
        const viewportRight = startCol + renderedCols < columnLayout.getColumnCount()
            ? columnLayout.getOffset(startCol + renderedCols)
            : columnLayout.getTotalWidth()
        const viewportWidth = viewportRight - viewportLeft

        this.lastViewportLeft = viewportLeft
        this.lastViewportTop = viewportTop

        setStyleIfChanged(scaffold.viewport, 'top', `${viewportTop}px`)
        setStyleIfChanged(scaffold.viewport, 'left', `${viewportLeft}px`)
        setStyleIfChanged(scaffold.viewport, 'width', `${viewportWidth}px`)
        setStyleIfChanged(scaffold.viewport, 'height', `${renderedRows * this.config.rowHeight}px`)

        const active = selection.active

        for (let ri = 0; ri < pool.poolRows; ri++) {
            const rowDiv = pool.rowDivs[ri]
            if (ri < renderedRows) {
                const dataRow = startRow + ri
                // The stripe follows the data row, because this element shows a different row after a scroll
                setClassIfChanged(rowDiv, dataRow % 2 === 1 ? 'vv-pool-row vv-row vv-row-alt' : 'vv-pool-row vv-row')
                setStyleIfChanged(rowDiv, 'top', `${ri * this.config.rowHeight}px`)
                setAttrIfChanged(rowDiv, 'data-row', String(dataRow + 1))
                setAttrIfChanged(rowDiv, 'aria-rowindex', String(dataRow + 1))

                for (let ci = 0; ci < pool.poolCols; ci++) {
                    const cell = pool.cells[ri][ci]
                    if (ci < renderedCols) {
                        const dataCol = startCol + ci
                        const coord: MatlabCellCoord = { row: dataRow + 1, col: dataCol + 1 }
                        // The same text copy uses, so what is shown, read aloud and copied never differ
                        const raw = chunkCache.get(dataRow, dataCol)
                        const shown = raw == null ? null : cellDisplayText(raw)
                        const isSelected = selection.rows.selected[ri] && selection.cols.selected[ci]
                        const isActive = active != null && active.row === coord.row && active.col === coord.col

                        setClassIfChanged(cell, this.cellClass(selection, ri, ci, renderedRows, renderedCols, raw == null, isSelected, isActive))
                        setAttrIfChanged(cell, 'id', cellElementId(coord))
                        setAttrIfChanged(cell, 'data-row', String(coord.row))
                        setAttrIfChanged(cell, 'data-col', String(coord.col))
                        setAttrIfChanged(cell, 'aria-colindex', String(coord.col))
                        setAttrIfChanged(cell, 'aria-selected', isSelected ? 'true' : 'false')
                        setWidthIfChanged(cell, columnLayout.getWidth(dataCol))

                        const text = shown ?? ''
                        if (cell.textContent !== text) {
                            cell.textContent = text
                        }
                        setAttrIfChanged(cell, 'aria-label', this.cellLabel(varName, rows, columns, dataRow, dataCol, shown))
                    } else {
                        this.resetCell(cell)
                    }
                }
            } else {
                setClassIfChanged(rowDiv, 'vv-pool-row')
                removeAttrIfPresent(rowDiv, 'aria-rowindex')
                removeAttrIfPresent(rowDiv, 'data-row')
                for (let ci = 0; ci < pool.poolCols; ci++) {
                    this.resetCell(pool.cells[ri][ci])
                }
            }
        }

        setStyleIfChanged(pool.colHeaderContainer, 'transform', `translateX(${viewportLeft - scrollLeft}px)`)
        this.renderColHeaders(pool, startCol, renderedCols, columnLayout, columns, selection)

        setStyleIfChanged(pool.rowHeaderContainer, 'transform', `translateY(${startRow * this.config.rowHeight - scrollTop}px)`)
        this.renderRowHeaders(pool, startRow, renderedRows, rows, selection)

        this.renderActiveProxy(scaffold, range, columnLayout, columns, rows, chunkCache, selection, viewportModel, varName)
    }

    /**
     * Builds a cell's class list. Edge classes mark the outer border of each selected block: a side gets
     * one when the neighbour on that side isn't selected. Within the matrix-shaped selection the cell's
     * column (or row) is selected too, so the neighbour's state is just that of its row (or column).
     */
    private cellClass (selection: SelectionSnapshot, ri: number, ci: number, renderedRows: number, renderedCols: number, isLoading: boolean, isSelected: boolean, isActive: boolean): string {
        let cls = 'vv-pool-cell vv-cell'
        if (isLoading) cls += ' vv-cell-loading'
        if (isSelected) {
            cls += ' vv-cell-selected'
            const rowsSel = selection.rows
            const colsSel = selection.cols
            const aboveSelected = ri === 0 ? rowsSel.beforeSelected : rowsSel.selected[ri - 1]
            const belowSelected = ri === renderedRows - 1 ? rowsSel.afterSelected : rowsSel.selected[ri + 1]
            const leftSelected = ci === 0 ? colsSel.beforeSelected : colsSel.selected[ci - 1]
            const rightSelected = ci === renderedCols - 1 ? colsSel.afterSelected : colsSel.selected[ci + 1]
            if (!aboveSelected) cls += ' vv-sel-top'
            if (!belowSelected) cls += ' vv-sel-bottom'
            if (!leftSelected) cls += ' vv-sel-left'
            if (!rightSelected) cls += ' vv-sel-right'
        }
        if (isActive) cls += ' vv-cell-active'
        return cls
    }

    /** The accessible name of a cell: unchanged from before multi-selection, so single-cell speech is the same. */
    private cellLabel (varName: string, rows: VariableRows | null, columns: VariableColumns | null, dataRow: number, dataCol: number, raw: string | null): string {
        const rowLabel = rows?.labels != null && dataRow < rows.labels.length ? rows.labels[dataRow].name : String(dataRow + 1)
        const colLabel = columns?.labels != null && dataCol < columns.labels.length ? columns.labels[dataCol].name : String(dataCol + 1)
        return raw == null
            ? `${varName} row ${rowLabel} column ${colLabel} loading`
            : `${varName} row ${rowLabel} column ${colLabel} value ${raw}`
    }

    /** Returns an unused pool cell to its idle state. */
    private resetCell (cell: HTMLDivElement): void {
        setClassIfChanged(cell, 'vv-pool-cell')
        removeAttrIfPresent(cell, 'id')
        if (cell.textContent !== '') cell.textContent = ''
        setWidthIfChanged(cell, null)
        removeAttrIfPresent(cell, 'aria-colindex')
        setAttrIfChanged(cell, 'aria-selected', 'false')
        removeAttrIfPresent(cell, 'data-row')
        removeAttrIfPresent(cell, 'data-col')
    }

    /**
     * Column headers: "selected" when the column is in the selection, "full" when it is fully selected
     * (the rows axis is "all"), "active" for the active cell's column. Only full headers report
     * aria-selected, because only they stand for a whole selected column.
     */
    private renderColHeaders (pool: CellPool, startCol: number, renderedCols: number, columnLayout: ColumnLayout, columns: VariableColumns | null, selection: SelectionSnapshot): void {
        const active = selection.active
        for (let ci = 0; ci < pool.poolCols; ci++) {
            const header = pool.colHeaders[ci]
            const label = pool.colHeaderLabels[ci]
            const handle = header.lastElementChild as HTMLElement | null
            if (ci < renderedCols) {
                const colIdx = startCol + ci
                const isSelected = selection.cols.selected[ci]
                const isFull = isSelected && selection.rows.all
                const isActive = active != null && active.col === colIdx + 1
                setClassIfChanged(header, headerClass('vv-pool-col-header vv-col-header', isSelected, isFull, isActive))
                setAttrIfChanged(header, 'data-col', String(colIdx + 1))
                setAttrIfChanged(header, 'aria-colindex', String(colIdx + 1))
                setFullSelected(header, isFull)
                setWidthIfChanged(header, columnLayout.getWidth(colIdx))
                if (handle != null) setClassIfChanged(handle, 'vv-col-resize-handle')
                const text = columns?.labels != null && colIdx < columns.labels.length ? columns.labels[colIdx].name : String(colIdx + 1)
                if (label.textContent !== text) label.textContent = text
            } else {
                setClassIfChanged(header, 'vv-pool-col-header')
                removeAttrIfPresent(header, 'data-col')
                removeAttrIfPresent(header, 'aria-colindex')
                setFullSelected(header, false)
                if (label.textContent !== '') label.textContent = ''
                setWidthIfChanged(header, null)
                if (handle != null) setClassIfChanged(handle, '')
            }
        }
    }

    /** Row headers, with the same selected / full / active rules as column headers. */
    private renderRowHeaders (pool: CellPool, startRow: number, renderedRows: number, rows: VariableRows | null, selection: SelectionSnapshot): void {
        const active = selection.active
        for (let ri = 0; ri < pool.poolRows; ri++) {
            const header = pool.rowHeaders[ri]
            if (ri < renderedRows) {
                const rowIdx = startRow + ri
                const isSelected = selection.rows.selected[ri]
                const isFull = isSelected && selection.cols.all
                const isActive = active != null && active.row === rowIdx + 1
                setClassIfChanged(header, headerClass('vv-pool-row-header vv-row-header', isSelected, isFull, isActive))
                setAttrIfChanged(header, 'data-row', String(rowIdx + 1))
                setAttrIfChanged(header, 'aria-rowindex', String(rowIdx + 1))
                setFullSelected(header, isFull)
                const text = rows?.labels != null && rowIdx < rows.labels.length ? rows.labels[rowIdx].name : String(rowIdx + 1)
                if (header.textContent !== text) header.textContent = text
            } else {
                setClassIfChanged(header, 'vv-pool-row-header')
                removeAttrIfPresent(header, 'data-row')
                removeAttrIfPresent(header, 'aria-rowindex')
                setFullSelected(header, false)
                if (header.textContent !== '') header.textContent = ''
            }
        }
    }

    /**
     * Shows the proxy, with the active cell's id, indices, selected state and label, while the active cell
     * is outside the rendered window; hides it and drops its id otherwise, so no id is ever duplicated.
     * It sits at the cell's real content position so screen magnifiers that follow focus point at the
     * right place. It uses the cached value if there is one and never fetches data.
     */
    private renderActiveProxy (scaffold: GridScaffold, range: RenderedRange, columnLayout: ColumnLayout, columns: VariableColumns | null, rows: VariableRows | null, chunkCache: ChunkCache, selection: SelectionSnapshot, viewportModel: ViewportModel, varName: string): void {
        const proxyRow = scaffold.activeProxyRow
        const proxyCell = scaffold.activeProxyCell
        const active = selection.active
        const inWindow = active != null &&
            active.row > range.startRow && active.row <= range.startRow + range.renderedRows &&
            active.col > range.startCol && active.col <= range.startCol + range.renderedCols

        if (active == null || inWindow) {
            if (!proxyRow.hidden) proxyRow.hidden = true
            removeAttrIfPresent(proxyCell, 'id')
            return
        }

        const dataRow = active.row - 1
        const dataCol = active.col - 1
        const raw = chunkCache.get(dataRow, dataCol)
        if (proxyRow.hidden) proxyRow.hidden = false
        setStyleIfChanged(proxyRow, 'top', `${viewportModel.rowTop(active.row)}px`)
        setStyleIfChanged(proxyRow, 'left', `${columnLayout.getOffset(dataCol)}px`)
        setAttrIfChanged(proxyRow, 'aria-rowindex', String(active.row))
        setWidthIfChanged(proxyCell, columnLayout.getWidth(dataCol))
        setAttrIfChanged(proxyCell, 'id', cellElementId(active))
        setAttrIfChanged(proxyCell, 'aria-colindex', String(active.col))
        setAttrIfChanged(proxyCell, 'aria-selected', selection.activeSelected ? 'true' : 'false')
        setAttrIfChanged(proxyCell, 'aria-label', this.cellLabel(varName, rows, columns, dataRow, dataCol, raw))
    }

    /**
     * Applies CSS transforms to pin column and row header containers in sync with scroll position.
     * @param pool - The cell pool containing the header containers.
     * @param scrollTop - Current vertical scroll offset for row header alignment.
     * @param scrollLeft - Current horizontal scroll offset for column header alignment.
     */
    pinHeaders (pool: CellPool, scrollTop: number, scrollLeft: number): void {
        setStyleIfChanged(pool.colHeaderContainer, 'transform', `translateX(${this.lastViewportLeft - scrollLeft}px)`)
        setStyleIfChanged(pool.rowHeaderContainer, 'transform', `translateY(${this.lastViewportTop - scrollTop}px)`)
    }

    /**
     * Updates the spacer element width after a column resize to maintain correct scroll range.
     * @param scaffold - The grid scaffold containing the spacer element.
     * @param columnLayout - The column layout with updated total width.
     */
    updateSpacerWidth (scaffold: GridScaffold, columnLayout: ColumnLayout): void {
        const totalWidth = columnLayout.getTotalWidth() + this.config.scrollPadding
        scaffold.spacer.style.width = `${totalWidth}px`
    }
}

// ── Write-on-change helpers ────────────────────────────────────────
// Reading a property is cheap; writing one, even with the same value, can trigger style
// recalculation and, for ARIA attributes, a screen reader event.

function setClassIfChanged (el: HTMLElement, className: string): void {
    if (el.className !== className) el.className = className
}

function setAttrIfChanged (el: HTMLElement, name: string, value: string): void {
    if (el.getAttribute(name) !== value) el.setAttribute(name, value)
}

function removeAttrIfPresent (el: HTMLElement, name: string): void {
    if (el.hasAttribute(name)) el.removeAttribute(name)
}

/** Positioning properties render and pinHeaders write on every frame. */
type PositionStyle = 'top' | 'left' | 'width' | 'height' | 'transform'

function setStyleIfChanged (el: HTMLElement, property: PositionStyle, value: string): void {
    if (el.style[property] !== value) el.style[property] = value
}

/** Sets width and min-width together (flex rows would otherwise shrink cells); null clears both. */
function setWidthIfChanged (el: HTMLElement, width: number | null): void {
    const value = width == null ? '' : `${width}px`
    if (el.style.width !== value) el.style.width = value
    if (el.style.minWidth !== value) el.style.minWidth = value
}

/** aria-selected on a header only while its whole row or column is selected; absent otherwise. */
function setFullSelected (header: HTMLElement, isFull: boolean): void {
    if (isFull) {
        setAttrIfChanged(header, 'aria-selected', 'true')
    } else {
        removeAttrIfPresent(header, 'aria-selected')
    }
}

function headerClass (base: string, isSelected: boolean, isFull: boolean, isActive: boolean): string {
    let cls = base
    if (isSelected) cls += ' vv-header-selected'
    if (isFull) cls += ' vv-header-full'
    if (isActive) cls += ' vv-header-active'
    return cls
}
