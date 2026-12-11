// Copyright 2026 The MathWorks, Inc.

import * as l10n from '@vscode/l10n'
import { Interval, ReadonlyAxisSelection } from './AxisSelection'
import { SelectionAction } from './GridSelectionModel'
import { MatlabCellCoord } from '../types'

/**
 * Most row ranges + column ranges the spoken summary lists before it switches to describing the last
 * action. It counts listed ranges, not blocks, because that is what decides how long the sentence is.
 */
export const SPOKEN_RANGE_LIMIT = 5

/** Tables say "entire table" where other variables say "entire array". */
export type VariableKind = 'array' | 'table'

/** The selection as the formatter sees it. */
export interface SelectionText {
    readonly varName: string
    readonly rows: ReadonlyAxisSelection
    readonly cols: ReadonlyAxisSelection
    readonly anchor: MatlabCellCoord | null
    readonly active: MatlabCellCoord | null
}

/**
 * One axis described once, so the status bar, the spoken text and the full expression read the ranges
 * and the "all" flag in one place and can never disagree.
 */
interface AxisDescription {
    readonly all: boolean
    readonly intervals: readonly Interval[]
    readonly count: number
}

function describeAxis (axis: ReadonlyAxisSelection): AxisDescription {
    return { all: axis.isAll(), intervals: axis.getIntervals(), count: axis.count() }
}

// ── Status bar ─────────────────────────────────────────────────────

/**
 * Status bar text:
 * - nothing selected → blank;
 * - exactly the active cell → `x(3,2) = 0.5`, as before multi-selection;
 * - anything else → the size first, then the expression, e.g. `4×10  x([1,3:5],:)`.
 * The size comes first so that when long text is cut off (narrow panel, 200% zoom) the end of the
 * expression is lost, never the size.
 * @param selection - The selection to describe.
 * @param activeValue - The active cell's display value, or null if it isn't loaded.
 */
export function formatStatusText (selection: SelectionText, activeValue: string | null): string {
    const rows = describeAxis(selection.rows)
    const cols = describeAxis(selection.cols)
    if (rows.count === 0 || cols.count === 0) return ''

    const active = selection.active
    const isExactlyActive = rows.count === 1 && cols.count === 1 && active != null &&
        selection.rows.contains(active.row) && selection.cols.contains(active.col)
    if (isExactlyActive && active != null) {
        return `${selection.varName}(${active.row},${active.col}) = ${activeValue ?? ''}`
    }
    return `${rows.count}×${cols.count}  ${expressionOf(selection.varName, rows, cols)}`
}

/**
 * The complete, uncut indexing expression, e.g. `x([1,3:5],:)`, using real numbers and never `end`.
 * It pre-fills select by index and, in Phase 2, "Paste as expression".
 */
export function formatFullExpression (varName: string, rows: ReadonlyAxisSelection, cols: ReadonlyAxisSelection): string {
    return expressionOf(varName, describeAxis(rows), describeAxis(cols))
}

function expressionOf (varName: string, rows: AxisDescription, cols: AxisDescription): string {
    return `${varName}(${axisExpression(rows)},${axisExpression(cols)})`
}

/**
 * `:` for "all", `5`, `2:5`, or `[1,3:5]`. A range that happens to cover the axis stays a range: it
 * covers the axis only at today's size, while "all" follows the variable as it grows.
 */
function axisExpression (axis: AxisDescription): string {
    if (axis.all) return ':'
    const items = axis.intervals.map(i => i.start === i.end ? String(i.start) : `${i.start}:${i.end}`)
    return items.length === 1 ? items[0] : `[${items.join(',')}]`
}

// ── Spoken text ────────────────────────────────────────────────────

/**
 * What the screen reader hears for a multi-cell selection. The variable name comes first, row before
 * column, and the total cell count is always stated. "selected" is never added to a cell label, because
 * the screen reader already says it from aria-selected.
 * @param selection - The selection to describe.
 * @param kind - Whether the variable is a table ("entire table") or not ("entire array").
 * @param lastAction - What the latest change did; used once the selection is too fragmented to list.
 */
export function formatSpokenSelection (selection: SelectionText, kind: VariableKind, lastAction: SelectionAction): string {
    const v = selection.varName
    const rows = describeAxis(selection.rows)
    const cols = describeAxis(selection.cols)
    const total = rows.count * cols.count
    if (total === 0) return `${v} no cells selected`

    if (rows.all && cols.all) {
        return `${v} entire ${kind === 'table' ? 'table' : 'array'}, ${cellsTotal(total)}`
    }

    const rowItems = rows.all ? 1 : rows.intervals.length
    const colItems = cols.all ? 1 : cols.intervals.length
    const blocks = rowItems * colItems

    if (blocks === 1) {
        if (rows.all) return `${v} all rows, ${axisList('column', 'columns', cols)}, ${cellsTotal(total)}`
        if (cols.all) return `${v} ${axisList('row', 'rows', rows)}, all columns, ${cellsTotal(total)}`
        const top = rows.intervals[0]
        const left = cols.intervals[0]
        return `${v} ${blockPhrase(top.start, left.start, top.end, left.end)}, ${cellsTotal(total)}`
    }

    if (rowItems + colItems <= SPOKEN_RANGE_LIMIT) {
        const rowsText = rows.all ? 'all rows' : axisList('row', 'rows', rows)
        const colsText = cols.all ? 'all columns' : axisList('column', 'columns', cols)
        return `${v} ${cellCount(total)} selected across ${blocks} ranges: ${rowsText}, ${colsText}`
    }

    return `${v} ${lastActionPhrase(selection, lastAction)}. Total: ${cellCount(total)} across ${blocks} ranges`
}

/**
 * The selection in words for copy messages, without the variable name or a cell count, e.g.
 * "Copying row 3 column 3 to row 12 column 5". Copy messages use the same wording as the selection announcements.
 * A selection too fragmented to list is summarised by its size, so a notification never grows without bound.
 * @param rows - The selected rows.
 * @param cols - The selected columns.
 * @param kind - Whether the variable is a table ("entire table") or not ("entire array").
 */
export function formatSelectionDescription (rows: ReadonlyAxisSelection, cols: ReadonlyAxisSelection, kind: VariableKind): string {
    const r = describeAxis(rows)
    const c = describeAxis(cols)
    if (r.all && c.all) return kind === 'table' ? l10n.t('entire table') : l10n.t('entire array')

    const rowItems = r.all ? 1 : r.intervals.length
    const colItems = c.all ? 1 : c.intervals.length
    if (rowItems === 1 && colItems === 1 && !r.all && !c.all) {
        const block = { top: r.intervals[0].start, bottom: r.intervals[0].end, left: c.intervals[0].start, right: c.intervals[0].end }
        if (block.top === block.bottom && block.left === block.right) return l10n.t('row {row} column {column}', { row: block.top, column: block.left })
        return l10n.t('row {top} column {left} to row {bottom} column {right}', block)
    }
    // Too fragmented to list, so always several cells in several ranges: only the plural form is needed
    if (rowItems + colItems > SPOKEN_RANGE_LIMIT) return l10n.t('{cells} cells in {ranges} ranges', { cells: r.count * c.count, ranges: rowItems * colItems })

    const rowsText = r.all ? l10n.t('all rows') : describedRows(r)
    const colsText = c.all ? l10n.t('all columns') : describedColumns(c)
    return l10n.t({
        message: '{rows}, {columns}',
        args: { rows: rowsText, columns: colsText },
        comment: 'Selected cells, e.g. "rows 1 to 3 and 7, all columns". {rows} and {columns} are translated separately.'
    })
}

// The described* helpers are separate from axisList because the description appears in notifications and is
// translated, while axisList builds screen-reader-only text that stays in English.

function describedRows (axis: AxisDescription): string {
    const list = describedPositions(axis)
    return isSinglePosition(axis) ? l10n.t('row {list}', { list }) : l10n.t('rows {list}', { list })
}

function describedColumns (axis: AxisDescription): string {
    const list = describedPositions(axis)
    return isSinglePosition(axis) ? l10n.t('column {list}', { list }) : l10n.t('columns {list}', { list })
}

function isSinglePosition (axis: AxisDescription): boolean {
    return axis.intervals.length === 1 && axis.intervals[0].start === axis.intervals[0].end
}

/** The ranges of one axis as a list, e.g. "1 to 3, 5 and 7". */
function describedPositions (axis: AxisDescription): string {
    const items = axis.intervals.map(i => i.start === i.end ? String(i.start) : l10n.t('{start} to {end}', { start: i.start, end: i.end }))
    if (items.length <= 1) return items.join('')
    return l10n.t({
        message: '{items} and {last}',
        args: { items: items.slice(0, -1).join(', '), last: items[items.length - 1] },
        comment: 'Joins row or column numbers, e.g. "1 to 3, 5 and 7". {items} is a comma-separated list.'
    })
}

/**
 * Positional label for a single cell, used only when the cell's own aria-label isn't available.
 * Matches the label format the grid gives its cells.
 */
export function formatCellLabel (varName: string, cell: MatlabCellCoord, value: string | null): string {
    return value == null
        ? `${varName} row ${cell.row} column ${cell.col} loading`
        : `${varName} row ${cell.row} column ${cell.col} value ${value}`
}

/**
 * The last action, naming the block between the anchor and the active cell. A Ctrl+click names only the
 * clicked cell, even though the matrix rule may change a whole row and column; the total shows the real change.
 */
function lastActionPhrase (selection: SelectionText, lastAction: SelectionAction): string {
    switch (lastAction) {
        case 'wholeRows':
            return 'selected whole rows'
        case 'wholeColumns':
            return 'selected whole columns'
        case 'toggleRemove':
            return `deselected ${anchorToActive(selection)}`
        case 'toggleAdd':
        case 'replace':
        case 'extend':
        case 'selectAll':
            return `selected ${anchorToActive(selection)}`
    }
}

function anchorToActive (selection: SelectionText): string {
    const anchor = selection.anchor ?? selection.active
    const active = selection.active ?? selection.anchor
    if (anchor == null || active == null) return 'cells'
    return blockPhrase(
        Math.min(anchor.row, active.row), Math.min(anchor.col, active.col),
        Math.max(anchor.row, active.row), Math.max(anchor.col, active.col)
    )
}

/** "row 4 column 4" for one cell, "range row 1 column 1 to row 5 column 5" for a block. */
function blockPhrase (top: number, left: number, bottom: number, right: number): string {
    if (top === bottom && left === right) return `row ${top} column ${left}`
    return `range row ${top} column ${left} to row ${bottom} column ${right}`
}

/** "row 5", "rows 3 to 12", "rows 1 to 2 and 5", "rows 1, 3 and 5". */
function axisList (singular: string, plural: string, axis: AxisDescription): string {
    const items = axis.intervals.map(i => i.start === i.end ? String(i.start) : `${i.start} to ${i.end}`)
    const isSingle = items.length === 1 && axis.intervals[0].start === axis.intervals[0].end
    return `${isSingle ? singular : plural} ${joinSpoken(items)}`
}

function joinSpoken (items: readonly string[]): string {
    if (items.length <= 1) return items.join('')
    return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

function cellCount (n: number): string {
    return n === 1 ? '1 cell' : `${n} cells`
}

function cellsTotal (n: number): string {
    return `${cellCount(n)} total`
}
