// Copyright 2026 The MathWorks, Inc.

import { AxisSelection, AxisSpec, ReadonlyAxisSelection } from './AxisSelection'
import { AxisSelectionState, GridSelectionState, MatlabCellCoord, MatlabRenderedAxis, MatlabRenderedWindow } from '../types'

/** Where a pointer gesture started. Header targets carry the first visible position on the other axis. */
export type GestureTarget =
    | { readonly kind: 'cell', readonly row: number, readonly col: number }
    | { readonly kind: 'rowHeader', readonly row: number, readonly firstVisibleCol: number }
    | { readonly kind: 'colHeader', readonly col: number, readonly firstVisibleRow: number }

/** Selection state of one axis over the rendered window, computed once per frame. */
export interface AxisSnapshot {
    /** One entry per position in the window, in screen order. */
    readonly selected: readonly boolean[]
    /** Whether the on-screen neighbour just before the window is selected; false at the grid edge. */
    readonly beforeSelected: boolean
    /** Whether the on-screen neighbour just after the window is selected; false at the grid edge. */
    readonly afterSelected: boolean
    readonly all: boolean
}

/** Everything the renderer needs about the selection for one frame, so it never queries the model per cell. */
export interface SelectionSnapshot {
    readonly rows: AxisSnapshot
    readonly cols: AxisSnapshot
    readonly active: MatlabCellCoord | null
    /** Whether the active cell is selected; needed when it is outside the window (the active-cell proxy). */
    readonly activeSelected: boolean
}

/**
 * What a selection change did, which decides how the spoken summary describes it:
 * replace (plain click, drag, arrow, right-click), extend (Shift), toggleAdd / toggleRemove (Ctrl/Cmd,
 * with or without Shift), selectAll, wholeRows (Shift+Space), wholeColumns (Ctrl+Space).
 */
export type SelectionAction = 'replace' | 'extend' | 'toggleAdd' | 'toggleRemove' | 'selectAll' | 'wholeRows' | 'wholeColumns'

type GestureAction = 'add' | 'remove'

/** Which modifiers started the gesture; Ctrl/Cmd gestures set lastChangeWasToggle when they end. */
type GestureModifier = 'none' | 'shift' | 'toggle' | 'toggleShift'

/** What a begin* method decides before the shared gesture routine runs. */
interface GesturePlan {
    readonly target: GestureTarget
    readonly anchorRow: number
    readonly anchorCol: number
    readonly action: GestureAction
    readonly modifier: GestureModifier
}

/** What a gesture fixes when it starts; every move re-applies it from the base. */
interface Gesture {
    readonly kind: GestureTarget['kind']
    readonly anchorRow: number
    readonly anchorCol: number
    /** First visible position on the axis a header gesture doesn't cover; becomes that axis's anchor and lead. */
    readonly otherAxisPosition: number
    readonly baseRows: AxisSelectionState
    readonly baseCols: AxisSelectionState
    readonly action: GestureAction
    readonly modifier: GestureModifier
    lastRow: number
    lastCol: number
}

/**
 * The 2-D selection: a rows axis × a columns axis, plus the active cell (the two leads) and the
 * anchor cell (the two anchors). Owns every rule that involves both axes, so callers can't break them:
 * the gesture rules, the keyboard rules, one add-or-remove decision per action, and the empty-axis rule.
 */
export class GridSelectionModel {
    private readonly rows = new AxisSelection()
    private readonly cols = new AxisSelection()
    private numRows: number = 0
    private numCols: number = 0
    private version: number = 0
    private gesture: Gesture | null = null
    /**
     * Set by a Ctrl/Cmd gesture. The next Shift action then grows from the active cell rather than the
     * anchor, because Shift drops the earlier ranges, including the one the old anchor belonged to.
     */
    private lastChangeWasToggle: boolean = false
    private lastAction: SelectionAction = 'replace'

    /**
     * Sets the grid size. Ranges are clipped and "all" axes stay "all". A running gesture ends first,
     * keeping its result, because its saved base no longer matches the grid.
     * @param numRows - Number of data rows.
     * @param numCols - Number of data columns.
     */
    setDimensions (numRows: number, numCols: number): void {
        this.endGesture()
        this.numRows = Math.max(0, numRows)
        this.numCols = Math.max(0, numCols)
        this.rows.setLength(this.numRows)
        this.cols.setLength(this.numCols)
        this.applyEmptyAxisRule()
        this.lastChangeWasToggle = false
        this.version++
    }

    // ── Pointer gestures ───────────────────────────────────────────

    /**
     * Starts a plain press: the block from the pressed position replaces the selection.
     * @param target - The pressed cell or header.
     */
    beginReplace (target: GestureTarget): void {
        if (!this.hasData()) return
        const pressed = this.pressedPosition(target)
        this.prepareSpanBase(target)
        this.startGesture({ target, anchorRow: pressed.row, anchorCol: pressed.col, action: 'add', modifier: 'none' })
    }

    /**
     * Starts a Shift press: the block from the anchor replaces the selection. Earlier ranges are
     * dropped, and after a Ctrl/Cmd gesture the anchor first moves to the active cell, since the range
     * the anchor came from is dropped too.
     * @param target - The pressed cell or header.
     */
    beginExtend (target: GestureTarget): void {
        if (!this.hasData()) return
        const anchor = this.extendAnchor(target)
        this.prepareSpanBase(target)
        this.startGesture({ target, anchorRow: anchor.row, anchorCol: anchor.col, action: 'add', modifier: 'shift' })
    }

    /**
     * Starts a Ctrl/Cmd press: the block from the pressed position is added to the selection, or
     * removed from it if the pressed cell (or header) was selected.
     * @param target - The pressed cell or header.
     */
    beginToggle (target: GestureTarget): void {
        if (!this.hasData()) return
        const pressed = this.pressedPosition(target)
        const action: GestureAction = this.isTargetSelected(target, pressed.row, pressed.col) ? 'remove' : 'add'
        this.prepareToggleBase(target)
        this.startGesture({ target, anchorRow: pressed.row, anchorCol: pressed.col, action, modifier: 'toggle' })
    }

    /**
     * Starts a Ctrl/Cmd+Shift press: the block from the existing anchor is added to the selection,
     * or removed if the anchor cell is not selected. Earlier ranges, including the previous extension, are kept.
     * @param target - The pressed cell or header.
     */
    beginToggleExtend (target: GestureTarget): void {
        if (!this.hasData()) return
        const pressed = this.pressedPosition(target)
        const anchorRow = this.rows.getAnchor() ?? pressed.row
        const anchorCol = this.cols.getAnchor() ?? pressed.col
        // With nothing selected the press must add, so a header press still selects its whole row or column
        const action: GestureAction = this.isEmpty() || this.isTargetSelected(target, anchorRow, anchorCol) ? 'add' : 'remove'
        this.prepareToggleBase(target)
        this.startGesture({ target, anchorRow, anchorCol, action, modifier: 'toggleShift' })
    }

    /**
     * Moves the end of the running gesture. Header gestures use only the coordinate on their own axis.
     * @param row - 1-based row under the pointer.
     * @param col - 1-based column under the pointer.
     */
    moveGestureTo (row: number, col: number): void {
        const gesture = this.gesture
        if (gesture == null) return
        const clampedRow = this.clamp(row, this.numRows)
        const clampedCol = this.clamp(col, this.numCols)
        const rowMoved = gesture.kind !== 'colHeader' && clampedRow !== gesture.lastRow
        const colMoved = gesture.kind !== 'rowHeader' && clampedCol !== gesture.lastCol
        if (!rowMoved && !colMoved) return
        this.applyGesture(gesture, clampedRow, clampedCol)
    }

    /** Ends the running gesture, keeping its result. */
    endGesture (): void {
        if (this.gesture == null) return
        this.lastChangeWasToggle = this.gesture.modifier === 'toggle' || this.gesture.modifier === 'toggleShift'
        this.gesture = null
    }

    isGestureActive (): boolean {
        return this.gesture != null
    }

    /**
     * Right-click (and Ctrl+click on macOS). Selected cells and fully selected rows or columns are left
     * alone so a later context menu acts on the whole selection; anything else acts like a plain click.
     * Never starts a gesture.
     * @param target - The pressed cell or header.
     */
    pressSecondary (target: GestureTarget): void {
        if (!this.hasData() || this.gesture != null) return
        if (this.isSecondaryNoOp(target)) return
        this.beginReplace(target)
        this.endGesture()
    }

    // ── Keyboard ───────────────────────────────────────────────────

    /**
     * Plain navigation: only the given cell is selected, and it becomes the anchor and active cell.
     * @param cell - 1-based target cell.
     */
    selectCell (cell: MatlabCellCoord): void {
        if (!this.hasData()) return
        this.rows.selectOnly(cell.row)
        this.cols.selectOnly(cell.col)
        this.finishChange('replace')
    }

    /**
     * Shift+navigation: the selection becomes the block from the anchor to the cell, which becomes the
     * active cell. An "all" axis that didn't move stays "all", so Shift+Right on whole columns adds the
     * next whole column.
     * @param cell - 1-based target cell.
     */
    extendActiveTo (cell: MatlabCellCoord): void {
        if (!this.hasData()) return
        if (this.lastChangeWasToggle) {
            this.moveAnchorToLead(this.rows)
            this.moveAnchorToLead(this.cols)
        }
        this.extendAxisTo(this.rows, this.clamp(cell.row, this.numRows))
        this.extendAxisTo(this.cols, this.clamp(cell.col, this.numCols))
        this.finishChange('extend')
    }

    /** Select all (Ctrl/Cmd+A, corner click). The anchor and active cell don't move. */
    selectAllCells (): void {
        if (!this.hasData()) return
        this.rows.selectAll()
        this.cols.selectAll()
        this.finishChange('selectAll')
    }

    /** Shift+Space: whole rows for the selected rows, or for the active cell's row when nothing is selected. */
    selectWholeRows (): void {
        if (!this.hasData()) return
        if (this.isEmpty()) this.selectLeadOnly(this.rows)
        this.cols.selectAll()
        this.finishChange('wholeRows')
    }

    /** Ctrl+Space: whole columns for the selected columns, or for the active cell's column when nothing is selected. */
    selectWholeColumns (): void {
        if (!this.hasData()) return
        if (this.isEmpty()) this.selectLeadOnly(this.cols)
        this.rows.selectAll()
        this.finishChange('wholeColumns')
    }

    /**
     * Ctrl+.: moves the anchor clockwise to the next corner of the selection's outer rectangle
     * (top-left → top-right → bottom-right → bottom-left) and the active cell to the opposite corner, so
     * Shift+Arrow can then grow or shrink any side. What is selected doesn't change. Corners that coincide
     * (a single row or column) are skipped, so presses alternate between the two ends; a single cell or
     * an empty selection has nothing to rotate. An anchor that isn't on a corner goes to the top-left first.
     * Every corner is a selected cell, even with gaps, because the selection is rows × columns.
     */
    rotateAnchor (): void {
        if (!this.hasData() || this.isEmpty()) return
        const top = this.firstSelected(this.rows)
        const bottom = this.lastSelected(this.rows)
        const left = this.firstSelected(this.cols)
        const right = this.lastSelected(this.cols)
        const corners: readonly MatlabCellCoord[] = [
            { row: top, col: left }, { row: top, col: right }, { row: bottom, col: right }, { row: bottom, col: left }
        ]
        const anchor = this.getAnchor()
        const current = anchor == null ? -1 : corners.findIndex(c => c.row === anchor.row && c.col === anchor.col)

        let next = 0
        if (current >= 0) {
            next = -1
            for (let step = 1; step < corners.length; step++) {
                const candidate = (current + step) % corners.length
                if (corners[candidate].row !== corners[current].row || corners[candidate].col !== corners[current].col) {
                    next = candidate
                    break
                }
            }
            // A single cell: every corner is the same cell
            if (next < 0) return
        }
        const opposite = corners[(next + 2) % corners.length]
        this.rows.setAnchorAndLead(corners[next].row, opposite.row)
        this.cols.setAnchorAndLead(corners[next].col, opposite.col)
        // Not a Ctrl/Cmd selection gesture, so the next Shift action keeps the rotated anchor
        this.lastChangeWasToggle = false
        this.version++
    }

    /**
     * Select by index: replaces the selection with a typed expression. A typed `:` is "all", so it
     * follows the variable if it grows; a typed 1:N stays a range. The anchor and active cell go to the
     * top-left selected cell.
     * It counts as a plain action, so the next Shift action keeps that anchor.
     * @param rows - The parsed rows subscript.
     * @param cols - The parsed columns subscript.
     */
    selectByExpression (rows: AxisSpec, cols: AxisSpec): void {
        this.endGesture()
        if (!this.hasData()) return
        this.applySpec(this.rows, rows)
        this.applySpec(this.cols, cols)
        const firstRow = this.firstSelected(this.rows)
        const firstCol = this.firstSelected(this.cols)
        this.rows.setAnchorAndLead(firstRow, firstRow)
        this.cols.setAnchorAndLead(firstCol, firstCol)
        this.finishChange('replace')
    }

    /** Makes (1,1) the active cell, the anchor and the only selected cell: grid built, or class changed. */
    resetToFirstCell (): void {
        this.endGesture()
        if (!this.hasData()) return
        this.rows.selectOnly(1)
        this.cols.selectOnly(1)
        this.finishChange('replace')
    }

    // ── State ──────────────────────────────────────────────────────

    /** The whole selection, for saving when the panel is hidden and for carrying it through a resize. */
    toState (): GridSelectionState {
        return { rows: this.rows.toState(), cols: this.cols.toState() }
    }

    /**
     * Applies a selection captured at another grid size (a resize, or a saved state), following
     * positions, not values:
     * - "all" axes stay "all", and ranges are clipped to the current size;
     * - an anchor or active position that still exists is kept; one that was removed moves, per axis, to
     *   the nearest selected position, ties going lower;
     * - a selection that was not empty and has nothing left becomes (1,1); one that was already empty
     *   stays empty, with the active cell clamped into range.
     * Call setDimensions first, so the axes have their new lengths.
     * @param state - A state from toState, possibly from a different grid size.
     */
    applyState (state: GridSelectionState): void {
        this.endGesture()
        if (!this.hasData()) return
        const wasEmpty = !hasPositions(state.rows) || !hasPositions(state.cols)

        this.rows.applyState(state.rows)
        this.cols.applyState(state.cols)
        this.applyEmptyAxisRule()

        if (this.isEmpty() && !wasEmpty) {
            this.rows.selectOnly(1)
            this.cols.selectOnly(1)
        } else if (this.isEmpty()) {
            this.keepInRange(this.rows, state.rows)
            this.keepInRange(this.cols, state.cols)
        } else {
            this.relocateRemoved(this.rows, state.rows, this.numRows)
            this.relocateRemoved(this.cols, state.cols, this.numCols)
        }
        this.lastChangeWasToggle = false
        this.lastAction = 'replace'
        this.version++
    }

    // ── Queries ────────────────────────────────────────────────────

    getRows (): ReadonlyAxisSelection {
        return this.rows
    }

    getCols (): ReadonlyAxisSelection {
        return this.cols
    }

    isSelected (row: number, col: number): boolean {
        return this.rows.contains(row) && this.cols.contains(col)
    }

    /** True when no cell is selected; there may still be an active cell. */
    isEmpty (): boolean {
        return this.rows.isEmpty() || this.cols.isEmpty()
    }

    getActive (): MatlabCellCoord | null {
        return this.coordOrNull(this.rows.getLead(), this.cols.getLead())
    }

    getAnchor (): MatlabCellCoord | null {
        return this.coordOrNull(this.rows.getAnchor(), this.cols.getAnchor())
    }

    getSelectedSize (): [number, number] {
        return [this.rows.count(), this.cols.count()]
    }

    isSingleCell (): boolean {
        return this.rows.count() === 1 && this.cols.count() === 1
    }

    /** What the latest selection change did; the spoken summary names it when the selection is too fragmented to list. */
    getLastAction (): SelectionAction {
        return this.lastAction
    }

    /** Increases on every change to the selection, anchor or active cell, so callers can skip unchanged work. */
    getVersion (): number {
        return this.version
    }

    /**
     * Builds the per-frame selection state for the rendered window, doing one lookup per row and per
     * column rather than one per cell.
     * @param window - The rendered window in 1-based positions.
     * @returns The snapshot for GridDomPool.render.
     */
    snapshot (window: MatlabRenderedWindow): SelectionSnapshot {
        const active = this.getActive()
        return {
            rows: this.axisSnapshot(this.rows, window.rows),
            cols: this.axisSnapshot(this.cols, window.cols),
            active,
            activeSelected: active != null && this.isSelected(active.row, active.col)
        }
    }

    // ── Gesture engine ─────────────────────────────────────────────

    /**
     * The one routine behind the four begin* methods: saves the base, fixes the anchor and action,
     * and applies the gesture at the pressed position.
     */
    private startGesture (plan: GesturePlan): void {
        const pressed = this.pressedPosition(plan.target)
        const gesture: Gesture = {
            kind: plan.target.kind,
            anchorRow: plan.anchorRow,
            anchorCol: plan.anchorCol,
            otherAxisPosition: this.otherAxisPosition(plan.target),
            baseRows: this.rows.toState(),
            baseCols: this.cols.toState(),
            action: plan.action,
            modifier: plan.modifier,
            lastRow: pressed.row,
            lastCol: pressed.col
        }
        this.gesture = gesture
        this.lastChangeWasToggle = false
        this.lastAction = actionOf(plan)
        this.applyGesture(gesture, pressed.row, pressed.col)
    }

    /**
     * Restores the base and applies the action to anchor..pointer on each covered axis. Starting from
     * the base every time is what makes dragging back shrink the block.
     */
    private applyGesture (gesture: Gesture, row: number, col: number): void {
        this.rows.applyState(gesture.baseRows)
        this.cols.applyState(gesture.baseCols)

        if (gesture.kind === 'colHeader') {
            this.rows.setAnchorAndLead(gesture.otherAxisPosition, gesture.otherAxisPosition)
        } else {
            this.applyAction(this.rows, gesture.action, gesture.anchorRow, row)
        }
        if (gesture.kind === 'rowHeader') {
            this.cols.setAnchorAndLead(gesture.otherAxisPosition, gesture.otherAxisPosition)
        } else {
            this.applyAction(this.cols, gesture.action, gesture.anchorCol, col)
        }

        gesture.lastRow = row
        gesture.lastCol = col
        this.applyEmptyAxisRule()
        this.version++
    }

    private applyAction (axis: AxisSelection, action: GestureAction, anchor: number, position: number): void {
        if (action === 'add') {
            axis.addRange(anchor, position)
        } else {
            axis.removeRange(anchor, position)
        }
        axis.setAnchorAndLead(anchor, position)
    }

    /** Base for plain and Shift gestures: the covered axes start empty, and a header's other axis is "all". */
    private prepareSpanBase (target: GestureTarget): void {
        if (target.kind !== 'colHeader') this.rows.clearPositions()
        if (target.kind !== 'rowHeader') this.cols.clearPositions()
        if (target.kind === 'rowHeader') this.cols.selectAll()
        if (target.kind === 'colHeader') this.rows.selectAll()
    }

    /**
     * Base for Ctrl/Cmd gestures: the current selection. A header press with nothing selected also makes
     * its other axis "all", otherwise it would store a row with no columns, which shows nothing.
     */
    private prepareToggleBase (target: GestureTarget): void {
        if (!this.isEmpty()) return
        if (target.kind === 'rowHeader') this.cols.selectAll()
        if (target.kind === 'colHeader') this.rows.selectAll()
    }

    /** The anchor a Shift gesture grows from: the existing anchor, or the active cell after a Ctrl/Cmd gesture. */
    private extendAnchor (target: GestureTarget): MatlabCellCoord {
        const pressed = this.pressedPosition(target)
        const rowSource = this.lastChangeWasToggle ? this.rows.getLead() : this.rows.getAnchor()
        const colSource = this.lastChangeWasToggle ? this.cols.getLead() : this.cols.getAnchor()
        return { row: rowSource ?? pressed.row, col: colSource ?? pressed.col }
    }

    /**
     * Whether the position counts as selected for a Ctrl/Cmd decision. For headers this is the header
     * form: the row (or column) is on its axis and the selection isn't empty.
     */
    private isTargetSelected (target: GestureTarget, row: number, col: number): boolean {
        if (this.isEmpty()) return false
        switch (target.kind) {
            case 'cell':
                return this.isSelected(row, col)
            case 'rowHeader':
                return this.rows.contains(row)
            case 'colHeader':
                return this.cols.contains(col)
        }
    }

    private isSecondaryNoOp (target: GestureTarget): boolean {
        switch (target.kind) {
            case 'cell':
                return this.isSelected(target.row, target.col)
            case 'rowHeader':
                return this.cols.isAll() && this.rows.contains(target.row)
            case 'colHeader':
                return this.rows.isAll() && this.cols.contains(target.col)
        }
    }

    /** The pressed position on both axes; a header uses the first visible position on its other axis. */
    private pressedPosition (target: GestureTarget): MatlabCellCoord {
        switch (target.kind) {
            case 'cell':
                return { row: this.clamp(target.row, this.numRows), col: this.clamp(target.col, this.numCols) }
            case 'rowHeader':
                return { row: this.clamp(target.row, this.numRows), col: this.clamp(target.firstVisibleCol, this.numCols) }
            case 'colHeader':
                return { row: this.clamp(target.firstVisibleRow, this.numRows), col: this.clamp(target.col, this.numCols) }
        }
    }

    private otherAxisPosition (target: GestureTarget): number {
        switch (target.kind) {
            case 'cell':
                return 0
            case 'rowHeader':
                return this.clamp(target.firstVisibleCol, this.numCols)
            case 'colHeader':
                return this.clamp(target.firstVisibleRow, this.numRows)
        }
    }

    // ── Keyboard helpers ───────────────────────────────────────────

    /**
     * Shift rules 1 and 2 for one axis: an axis that moved becomes anchor..position; one that didn't
     * keeps "all", or becomes anchor..lead.
     */
    private extendAxisTo (axis: AxisSelection, position: number): void {
        const lead = axis.getLead() ?? position
        const anchor = axis.getAnchor() ?? lead
        if (position !== lead) {
            axis.selectSpan(anchor, position)
        } else if (!axis.isAll()) {
            axis.selectSpan(anchor, lead)
        }
        axis.setAnchorAndLead(anchor, position)
    }

    /**
     * For one axis, an anchor or lead whose position no longer exists moves to the nearest selected
     * position. AxisSelection already clamped it to the new length, and clamping first loses nothing:
     * every remaining position is at or below the new length, so the nearest one is the same.
     */
    private relocateRemoved (axis: AxisSelection, saved: AxisSelectionState, length: number): void {
        const anchor = axis.getAnchor() ?? 1
        const lead = axis.getLead() ?? 1
        const anchorRemoved = saved.anchor == null || saved.anchor > length
        const leadRemoved = saved.lead == null || saved.lead > length
        axis.setAnchorAndLead(
            anchorRemoved ? (axis.nearestSelected(anchor) ?? anchor) : anchor,
            leadRemoved ? (axis.nearestSelected(lead) ?? lead) : lead
        )
    }

    /** For an empty selection, only the active position is moved into range; a missing one becomes 1. */
    private keepInRange (axis: AxisSelection, saved: AxisSelectionState): void {
        if (saved.anchor != null && saved.lead != null) return
        axis.setAnchorAndLead(axis.getAnchor() ?? 1, axis.getLead() ?? 1)
    }

    private applySpec (axis: AxisSelection, spec: AxisSpec): void {
        if (spec.kind === 'all') {
            axis.selectAll()
            return
        }
        axis.clearPositions()
        for (const interval of spec.intervals) axis.addRange(interval.start, interval.end)
    }

    /** First selected position on an axis: 1 on an "all" axis. Only called when the axis is not empty. */
    private firstSelected (axis: AxisSelection): number {
        return axis.getIntervals()[0]?.start ?? 1
    }

    /** Last selected position on an axis: its length on an "all" axis. Only called when the axis is not empty. */
    private lastSelected (axis: AxisSelection): number {
        const intervals = axis.getIntervals()
        return intervals[intervals.length - 1]?.end ?? 1
    }

    private moveAnchorToLead (axis: AxisSelection): void {
        const lead = axis.getLead()
        if (lead != null) axis.setAnchorAndLead(lead, lead)
    }

    /** Selects only the lead position on an axis, keeping its anchor. */
    private selectLeadOnly (axis: AxisSelection): void {
        const lead = axis.getLead()
        if (lead != null) axis.selectSpan(lead, lead)
    }

    // ── Shared rules ───────────────────────────────────────────────

    /**
     * The empty-axis rule: if either axis has no selected positions, both are cleared, keeping the anchor
     * and lead. Otherwise positions left on one axis would reappear on a later Ctrl+click. It runs at the
     * end of an operation, not inside one, so a header gesture can set one axis before the other.
     */
    private applyEmptyAxisRule (): void {
        if (this.rows.isEmpty() || this.cols.isEmpty()) {
            this.rows.clearPositions()
            this.cols.clearPositions()
        }
    }

    /** Common end of every keyboard change: empty-axis rule, lastChangeWasToggle cleared, action recorded, version bumped. */
    private finishChange (action: SelectionAction): void {
        this.applyEmptyAxisRule()
        this.lastChangeWasToggle = false
        this.lastAction = action
        this.version++
    }

    private axisSnapshot (axis: AxisSelection, rendered: MatlabRenderedAxis): AxisSnapshot {
        return {
            selected: rendered.positions.map(position => axis.contains(position)),
            beforeSelected: rendered.before != null && axis.contains(rendered.before),
            afterSelected: rendered.after != null && axis.contains(rendered.after),
            all: axis.isAll()
        }
    }

    private hasData (): boolean {
        return this.numRows > 0 && this.numCols > 0
    }

    private clamp (position: number, length: number): number {
        return Math.min(length, Math.max(1, position))
    }

    private coordOrNull (row: number | null, col: number | null): MatlabCellCoord | null {
        if (row == null || col == null) return null
        return { row, col }
    }
}

/** The SelectionAction a gesture plan performs. */
function actionOf (plan: GesturePlan): SelectionAction {
    switch (plan.modifier) {
        case 'none':
            return 'replace'
        case 'shift':
            return 'extend'
        case 'toggle':
        case 'toggleShift':
            return plan.action === 'add' ? 'toggleAdd' : 'toggleRemove'
    }
}

/** Whether a saved axis selected anything. */
function hasPositions (state: AxisSelectionState): boolean {
    return state.all || state.intervals.length > 0
}
