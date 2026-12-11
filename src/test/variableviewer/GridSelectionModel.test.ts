// Copyright 2026 The MathWorks, Inc.

// Unit tests for GridSelectionModel, the 2-D selection that owns every gesture and keyboard rule.
// The rules for cells, headers, drags, right-click and the keyboard, and an example contrasting Shift
// with Ctrl/Cmd+Shift, are tested as typed case arrays.
// Expected values are written out by hand, never computed with production code.

import { expect } from 'chai'
import { GridSelectionModel, GestureTarget, SelectionAction } from '../../variableviewer/grid/GridSelectionModel'
import { AxisSpec, Interval } from '../../variableviewer/grid/AxisSelection'
import { MatlabCellCoord } from '../../variableviewer/types'

// ── Helpers ──────────────────────────────────────────────────────

type Step = (model: GridSelectionModel) => void
type Begin = (model: GridSelectionModel, target: GestureTarget) => void

interface SelectionView {
    readonly rows: readonly Interval[]
    readonly cols: readonly Interval[]
    readonly rowsAll: boolean
    readonly colsAll: boolean
    readonly anchor: MatlabCellCoord | null
    readonly active: MatlabCellCoord | null
}

interface SelectionCase {
    readonly name: string
    readonly size: [number, number]
    readonly steps: readonly Step[]
    readonly expected: SelectionView
}

const cell = (row: number, col: number): GestureTarget => ({ kind: 'cell', row, col })
const rowHead = (row: number, firstVisibleCol: number): GestureTarget => ({ kind: 'rowHeader', row, firstVisibleCol })
const colHead = (col: number, firstVisibleRow: number): GestureTarget => ({ kind: 'colHeader', col, firstVisibleRow })

const PLAIN: Begin = (m, t) => m.beginReplace(t)
const SHIFT: Begin = (m, t) => m.beginExtend(t)
const CTRL: Begin = (m, t) => m.beginToggle(t)
const CTRL_SHIFT: Begin = (m, t) => m.beginToggleExtend(t)

/** One pointer gesture: press, move through the given cells, release. A click has no moves. */
function gesture (begin: Begin, target: GestureTarget, moves: ReadonlyArray<[number, number]>): Step {
    return m => {
        begin(m, target)
        for (const [row, col] of moves) m.moveGestureTo(row, col)
        m.endGesture()
    }
}

const click = (t: GestureTarget): Step => gesture(PLAIN, t, [])
const shiftClick = (t: GestureTarget): Step => gesture(SHIFT, t, [])
const ctrlClick = (t: GestureTarget): Step => gesture(CTRL, t, [])
const ctrlShiftClick = (t: GestureTarget): Step => gesture(CTRL_SHIFT, t, [])
const drag = (t: GestureTarget, ...moves: Array<[number, number]>): Step => gesture(PLAIN, t, moves)
const ctrlDrag = (t: GestureTarget, ...moves: Array<[number, number]>): Step => gesture(CTRL, t, moves)
const keySelect = (row: number, col: number): Step => m => m.selectCell({ row, col })
const keyExtend = (row: number, col: number): Step => m => m.extendActiveTo({ row, col })

const at = (row: number, col: number): MatlabCellCoord => ({ row, col })
const span = (start: number, end: number): Interval => ({ start, end })

/** A model of the given size that has just been built: (1,1) active and selected, as a new grid starts. */
function builtModel (size: [number, number]): GridSelectionModel {
    const model = new GridSelectionModel()
    model.setDimensions(size[0], size[1])
    model.resetToFirstCell()
    return model
}

function view (model: GridSelectionModel): SelectionView {
    return {
        rows: model.getRows().getIntervals(),
        cols: model.getCols().getIntervals(),
        rowsAll: model.getRows().isAll(),
        colsAll: model.getCols().isAll(),
        anchor: model.getAnchor(),
        active: model.getActive()
    }
}

function runCases (cases: readonly SelectionCase[]): void {
    for (const c of cases) {
        test(c.name, () => {
            // Setup
            const model = builtModel(c.size)

            // Exercise
            for (const step of c.steps) step(model)

            // Verify
            expect(view(model)).to.deep.equal(c.expected)
        })
    }
}

const EMPTY_AT = (active: MatlabCellCoord, anchor: MatlabCellCoord): SelectionView =>
    ({ rows: [], cols: [], rowsAll: false, colsAll: false, anchor, active })

// ── Tests ────────────────────────────────────────────────────────

suite('GridSelectionModel', () => {
    // Mouse on cells, as gestures that never moved
    suite('cells', () => {
        runCases([
            {
                name: 'a click selects only that cell, which becomes the anchor and active cell',
                size: [10, 10],
                steps: [click(cell(3, 4))],
                expected: { rows: [span(3, 3)], cols: [span(4, 4)], rowsAll: false, colsAll: false, anchor: at(3, 4), active: at(3, 4) }
            },
            {
                name: 'Shift+click selects the block from the anchor to the clicked cell',
                size: [10, 10],
                steps: [click(cell(2, 2)), shiftClick(cell(4, 5))],
                expected: { rows: [span(2, 4)], cols: [span(2, 5)], rowsAll: false, colsAll: false, anchor: at(2, 2), active: at(4, 5) }
            },
            {
                name: 'repeated Shift+clicks re-size from the same corner, so the anchor never moves',
                size: [10, 10],
                steps: [click(cell(2, 2)), shiftClick(cell(8, 8)), shiftClick(cell(5, 4))],
                expected: { rows: [span(2, 5)], cols: [span(2, 4)], rowsAll: false, colsAll: false, anchor: at(2, 2), active: at(5, 4) }
            },
            {
                name: 'Ctrl/Cmd+click on an unselected cell adds its row and column, keeping the shape matrix-like',
                size: [10, 10],
                steps: [click(cell(2, 2)), ctrlClick(cell(5, 6))],
                expected: { rows: [span(2, 2), span(5, 5)], cols: [span(2, 2), span(6, 6)], rowsAll: false, colsAll: false, anchor: at(5, 6), active: at(5, 6) }
            },
            {
                name: 'Ctrl/Cmd+click on a selected cell removes its whole row and column',
                size: [10, 10],
                steps: [drag(cell(1, 1), [4, 4]), ctrlClick(cell(2, 3))],
                expected: { rows: [span(1, 1), span(3, 4)], cols: [span(1, 2), span(4, 4)], rowsAll: false, colsAll: false, anchor: at(2, 3), active: at(2, 3) }
            },
            {
                name: 'Ctrl/Cmd+Shift+click with the anchor cell selected adds anchor..cell and keeps earlier ranges',
                size: [10, 10],
                steps: [click(cell(2, 2)), ctrlClick(cell(6, 6)), ctrlShiftClick(cell(8, 7))],
                expected: { rows: [span(2, 2), span(6, 8)], cols: [span(2, 2), span(6, 7)], rowsAll: false, colsAll: false, anchor: at(6, 6), active: at(8, 7) }
            },
            {
                name: 'Ctrl/Cmd+Shift+click with the anchor cell unselected removes anchor..cell',
                size: [10, 10],
                steps: [drag(cell(1, 1), [5, 5]), ctrlClick(cell(3, 3)), ctrlShiftClick(cell(4, 4))],
                expected: { rows: [span(1, 2), span(5, 5)], cols: [span(1, 2), span(5, 5)], rowsAll: false, colsAll: false, anchor: at(3, 3), active: at(4, 4) }
            },
            {
                name: 'Ctrl/Cmd+click on the only selected cell empties the selection, and that cell stays active',
                size: [10, 10],
                steps: [click(cell(2, 2)), ctrlClick(cell(2, 2))],
                expected: EMPTY_AT(at(2, 2), at(2, 2))
            },
            {
                name: 'empty-axis rule: rows {1,2} x column {1}, Ctrl+click (1,1), then Ctrl+click (3,3) selects only (3,3)',
                size: [10, 10],
                steps: [click(cell(1, 1)), shiftClick(cell(2, 1)), ctrlClick(cell(1, 1)), ctrlClick(cell(3, 3))],
                expected: { rows: [span(3, 3)], cols: [span(3, 3)], rowsAll: false, colsAll: false, anchor: at(3, 3), active: at(3, 3) }
            },
            {
                name: 'Ctrl+click with whole columns selected adds the new column for every row, as an explicit range',
                size: [10, 10],
                steps: [click(colHead(2, 1)), ctrlClick(cell(5, 4))],
                expected: { rows: [span(1, 10)], cols: [span(2, 2), span(4, 4)], rowsAll: false, colsAll: false, anchor: at(5, 4), active: at(5, 4) }
            }
        ])
    })

    // Mouse on headers and the top-left corner
    suite('headers and corner', () => {
        runCases([
            {
                name: 'a row header click selects the whole row; the active cell is in the first visible column',
                size: [10, 10],
                steps: [click(rowHead(3, 2))],
                expected: { rows: [span(3, 3)], cols: [span(1, 10)], rowsAll: false, colsAll: true, anchor: at(3, 2), active: at(3, 2) }
            },
            {
                name: 'a column header click selects the whole column; the active cell is in the first visible row',
                size: [10, 10],
                steps: [click(colHead(4, 5))],
                expected: { rows: [span(1, 10)], cols: [span(4, 4)], rowsAll: true, colsAll: false, anchor: at(5, 4), active: at(5, 4) }
            },
            {
                name: 'Shift+click on a row header selects whole rows from the anchor row',
                size: [10, 10],
                steps: [click(rowHead(3, 1)), shiftClick(rowHead(6, 1))],
                expected: { rows: [span(3, 6)], cols: [span(1, 10)], rowsAll: false, colsAll: true, anchor: at(3, 1), active: at(6, 1) }
            },
            {
                name: 'Ctrl/Cmd+click on an unselected row header adds the row and leaves columns as they are',
                size: [10, 10],
                steps: [click(rowHead(2, 1)), ctrlClick(rowHead(5, 1))],
                expected: { rows: [span(2, 2), span(5, 5)], cols: [span(1, 10)], rowsAll: false, colsAll: true, anchor: at(5, 1), active: at(5, 1) }
            },
            {
                name: 'Ctrl/Cmd+click on a selected row header removes the row',
                size: [10, 10],
                steps: [drag(rowHead(2, 1), [4, 1]), ctrlClick(rowHead(3, 1))],
                expected: { rows: [span(2, 2), span(4, 4)], cols: [span(1, 10)], rowsAll: false, colsAll: true, anchor: at(3, 1), active: at(3, 1) }
            },
            {
                name: 'Ctrl/Cmd+click on a header does not promote the other axis to "all", so one toggle never selects everything',
                size: [10, 10],
                steps: [click(cell(2, 2)), ctrlClick(colHead(5, 1))],
                expected: { rows: [span(2, 2)], cols: [span(2, 2), span(5, 5)], rowsAll: false, colsAll: false, anchor: at(1, 5), active: at(1, 5) }
            },
            {
                name: 'Ctrl/Cmd+click on a column header with nothing selected selects that whole column',
                size: [10, 10],
                steps: [click(cell(2, 2)), ctrlClick(cell(2, 2)), ctrlClick(colHead(4, 1))],
                expected: { rows: [span(1, 10)], cols: [span(4, 4)], rowsAll: true, colsAll: false, anchor: at(1, 4), active: at(1, 4) }
            },
            {
                name: 'Ctrl/Cmd+Shift+click on a header with nothing selected selects whole columns from the anchor',
                size: [10, 10],
                steps: [click(cell(2, 2)), ctrlClick(cell(2, 2)), ctrlShiftClick(colHead(5, 1))],
                expected: { rows: [span(1, 10)], cols: [span(2, 5)], rowsAll: true, colsAll: false, anchor: at(1, 2), active: at(1, 5) }
            },
            {
                name: 'Ctrl/Cmd+drag across column headers with nothing selected selects those whole columns',
                size: [10, 10],
                steps: [click(cell(2, 2)), ctrlClick(cell(2, 2)), ctrlDrag(colHead(3, 1), [1, 4])],
                expected: { rows: [span(1, 10)], cols: [span(3, 4)], rowsAll: true, colsAll: false, anchor: at(1, 3), active: at(1, 4) }
            },
            {
                name: 'select all (corner, Ctrl+A) marks both axes "all" and keeps the anchor and active cell',
                size: [10, 10],
                steps: [click(cell(3, 4)), m => m.selectAllCells()],
                expected: { rows: [span(1, 10)], cols: [span(1, 10)], rowsAll: true, colsAll: true, anchor: at(3, 4), active: at(3, 4) }
            }
        ])
    })

    // A click is a drag that didn't move; every move restarts from the selection the drag began with
    suite('drags', () => {
        runCases([
            {
                name: 'a plain drag selects the block from the press to the pointer; the active cell follows the pointer',
                size: [10, 10],
                steps: [drag(cell(2, 2), [3, 3], [4, 5])],
                expected: { rows: [span(2, 4)], cols: [span(2, 5)], rowsAll: false, colsAll: false, anchor: at(2, 2), active: at(4, 5) }
            },
            {
                name: 'dragging back shrinks the block and leaves no trail, because each move restarts from the base',
                size: [10, 10],
                steps: [drag(cell(2, 2), [6, 6], [3, 3])],
                expected: { rows: [span(2, 3)], cols: [span(2, 3)], rowsAll: false, colsAll: false, anchor: at(2, 2), active: at(3, 3) }
            },
            {
                name: 'a drag up and to the left works the same, with the anchor still at the press',
                size: [10, 10],
                steps: [drag(cell(5, 5), [2, 3])],
                expected: { rows: [span(2, 5)], cols: [span(3, 5)], rowsAll: false, colsAll: false, anchor: at(5, 5), active: at(2, 3) }
            },
            {
                name: 'Ctrl/Cmd+drag removal removes whole rows and columns, keeping the result matrix-shaped',
                size: [10, 10],
                steps: [drag(cell(1, 1), [10, 10]), ctrlDrag(cell(3, 3), [4, 4])],
                expected: { rows: [span(1, 2), span(5, 10)], cols: [span(1, 2), span(5, 10)], rowsAll: false, colsAll: false, anchor: at(3, 3), active: at(4, 4) }
            },
            {
                name: 'Ctrl/Cmd+drag adding keeps the earlier selection',
                size: [10, 10],
                steps: [click(cell(1, 1)), ctrlDrag(cell(5, 5), [6, 7])],
                expected: { rows: [span(1, 1), span(5, 6)], cols: [span(1, 1), span(5, 7)], rowsAll: false, colsAll: false, anchor: at(5, 5), active: at(6, 7) }
            },
            {
                name: 'a Ctrl/Cmd+drag removal can leave nothing selected; the pointer cell stays active',
                size: [10, 10],
                steps: [drag(cell(2, 2), [3, 3]), ctrlDrag(cell(2, 2), [3, 3])],
                expected: EMPTY_AT(at(3, 3), at(2, 2))
            },
            {
                name: 'a column header drag selects whole columns; the active cell is in the first visible row',
                size: [10, 10],
                steps: [drag(colHead(2, 1), [7, 4])],
                expected: { rows: [span(1, 10)], cols: [span(2, 4)], rowsAll: true, colsAll: false, anchor: at(1, 2), active: at(1, 4) }
            },
            {
                name: 'a row header drag uses only the row under the pointer, whatever column it is over',
                size: [10, 10],
                steps: [drag(rowHead(2, 3), [5, 9])],
                expected: { rows: [span(2, 5)], cols: [span(1, 10)], rowsAll: false, colsAll: true, anchor: at(2, 3), active: at(5, 3) }
            },
            {
                name: 'a drag past the edge stops at the first or last row and column',
                size: [10, 10],
                steps: [drag(cell(8, 8), [50, -3])],
                expected: { rows: [span(8, 10)], cols: [span(1, 8)], rowsAll: false, colsAll: false, anchor: at(8, 8), active: at(10, 1) }
            }
        ])
    })

    // Worked example: Ctrl/Cmd decides whether earlier ranges are kept.
    // Start: drag over rows 1-10 of column 1, then Ctrl/Cmd+drag along row 3 from column 5 to 6.
    suite('Shift vs Ctrl/Cmd+Shift example', () => {
        const start: readonly Step[] = [drag(cell(1, 1), [10, 1]), ctrlDrag(cell(3, 5), [3, 6])]

        runCases([
            {
                name: 'start: rows 1-10 x columns {1, 5, 6}, anchor (3,5), active (3,6)',
                size: [12, 12],
                steps: start,
                expected: { rows: [span(1, 10)], cols: [span(1, 1), span(5, 6)], rowsAll: false, colsAll: false, anchor: at(3, 5), active: at(3, 6) }
            },
            {
                name: 'Shift only, click (3,8): the anchor first moves to the active cell, and earlier ranges are dropped',
                size: [12, 12],
                steps: [...start, shiftClick(cell(3, 8))],
                expected: { rows: [span(3, 3)], cols: [span(6, 8)], rowsAll: false, colsAll: false, anchor: at(3, 6), active: at(3, 8) }
            },
            {
                name: 'Shift only, then click (3,5): the moved anchor is kept by the second Shift action',
                size: [12, 12],
                steps: [...start, shiftClick(cell(3, 8)), shiftClick(cell(3, 5))],
                expected: { rows: [span(3, 3)], cols: [span(5, 6)], rowsAll: false, colsAll: false, anchor: at(3, 6), active: at(3, 5) }
            },
            {
                name: 'Ctrl/Cmd+Shift, click (3,8): earlier ranges are kept and the anchor does not move',
                size: [12, 12],
                steps: [...start, ctrlShiftClick(cell(3, 8))],
                expected: { rows: [span(1, 10)], cols: [span(1, 1), span(5, 8)], rowsAll: false, colsAll: false, anchor: at(3, 5), active: at(3, 8) }
            },
            {
                name: 'Ctrl/Cmd+Shift, then click (3,5): the selection is unchanged, only the active cell moves',
                size: [12, 12],
                steps: [...start, ctrlShiftClick(cell(3, 8)), ctrlShiftClick(cell(3, 5))],
                expected: { rows: [span(1, 10)], cols: [span(1, 1), span(5, 8)], rowsAll: false, colsAll: false, anchor: at(3, 5), active: at(3, 5) }
            },
            {
                name: 'Shift with the anchor cell unselected still selects the block; Shift alone never removes',
                size: [10, 10],
                steps: [drag(cell(1, 1), [5, 5]), ctrlClick(cell(3, 3)), ctrlShiftClick(cell(4, 4)), shiftClick(cell(5, 5))],
                expected: { rows: [span(4, 5)], cols: [span(4, 5)], rowsAll: false, colsAll: false, anchor: at(4, 4), active: at(5, 5) }
            }
        ])
    })

    // Right-click on a selected cell or a fully selected header keeps the selection, so the context menu
    // can act on all of it; anywhere else it acts like a plain click
    suite('right-click', () => {
        runCases([
            {
                name: 'right-click on a selected cell changes nothing, so a context menu can act on the whole selection',
                size: [10, 10],
                steps: [drag(cell(1, 1), [3, 3]), m => m.pressSecondary(cell(2, 2))],
                expected: { rows: [span(1, 3)], cols: [span(1, 3)], rowsAll: false, colsAll: false, anchor: at(1, 1), active: at(3, 3) }
            },
            {
                name: 'right-click on an unselected cell acts like a plain click',
                size: [10, 10],
                steps: [drag(cell(1, 1), [3, 3]), m => m.pressSecondary(cell(5, 5))],
                expected: { rows: [span(5, 5)], cols: [span(5, 5)], rowsAll: false, colsAll: false, anchor: at(5, 5), active: at(5, 5) }
            },
            {
                name: 'right-click on the header of a fully selected row changes nothing',
                size: [10, 10],
                steps: [click(rowHead(3, 2)), m => m.pressSecondary(rowHead(3, 5))],
                expected: { rows: [span(3, 3)], cols: [span(1, 10)], rowsAll: false, colsAll: true, anchor: at(3, 2), active: at(3, 2) }
            },
            {
                name: 'right-click on the header of a partly selected row acts like a plain header click',
                size: [10, 10],
                steps: [drag(cell(3, 1), [3, 4]), m => m.pressSecondary(rowHead(3, 1))],
                expected: { rows: [span(3, 3)], cols: [span(1, 10)], rowsAll: false, colsAll: true, anchor: at(3, 1), active: at(3, 1) }
            }
        ])

        test('right-click never starts a gesture', () => {
            // Setup
            const model = builtModel([10, 10])

            // Exercise
            model.pressSecondary(cell(5, 5))

            // Verify
            expect(model.isGestureActive()).to.equal(false)
        })
    })

    // Keyboard selection methods
    suite('keyboard', () => {
        runCases([
            {
                name: 'selectCell selects only the target cell, which becomes the anchor and active cell (Arrow)',
                size: [10, 10],
                steps: [drag(cell(1, 1), [3, 3]), keySelect(4, 5)],
                expected: { rows: [span(4, 4)], cols: [span(5, 5)], rowsAll: false, colsAll: false, anchor: at(4, 5), active: at(4, 5) }
            },
            {
                name: 'extendActiveTo grows the block one cell at a time with the anchor fixed (Shift+Arrow)',
                size: [10, 10],
                steps: [click(cell(2, 2)), keyExtend(2, 3), keyExtend(3, 3)],
                expected: { rows: [span(2, 3)], cols: [span(2, 3)], rowsAll: false, colsAll: false, anchor: at(2, 2), active: at(3, 3) }
            },
            {
                name: 'extendActiveTo shrinks the block when moving back toward the anchor',
                size: [10, 10],
                steps: [click(cell(2, 2)), keyExtend(5, 5), keyExtend(3, 4)],
                expected: { rows: [span(2, 3)], cols: [span(2, 4)], rowsAll: false, colsAll: false, anchor: at(2, 2), active: at(3, 4) }
            },
            {
                name: 'Shift+Right on whole columns adds the next whole column; the unmoved rows axis stays "all"',
                size: [10, 10],
                steps: [click(colHead(2, 1)), keyExtend(1, 3)],
                expected: { rows: [span(1, 10)], cols: [span(2, 3)], rowsAll: true, colsAll: false, anchor: at(1, 2), active: at(1, 3) }
            },
            {
                name: 'Shift+Down after a column header click gives a block from the first visible row',
                size: [10, 10],
                steps: [click(colHead(2, 1)), keyExtend(2, 2)],
                expected: { rows: [span(1, 2)], cols: [span(2, 2)], rowsAll: false, colsAll: false, anchor: at(1, 2), active: at(2, 2) }
            },
            {
                name: 'Shift+navigation after a Ctrl/Cmd+drag grows from the active cell and drops earlier ranges',
                size: [10, 10],
                steps: [click(cell(1, 1)), ctrlDrag(cell(5, 5), [6, 6]), keyExtend(7, 6)],
                expected: { rows: [span(6, 7)], cols: [span(6, 6)], rowsAll: false, colsAll: false, anchor: at(6, 6), active: at(7, 6) }
            },
            {
                name: 'Ctrl+Shift+End drops earlier ranges: on the keyboard Ctrl means "to the edge"',
                size: [10, 10],
                steps: [click(cell(2, 2)), ctrlClick(cell(5, 5)), keyExtend(10, 10)],
                expected: { rows: [span(5, 10)], cols: [span(5, 10)], rowsAll: false, colsAll: false, anchor: at(5, 5), active: at(10, 10) }
            },
            {
                name: 'selectWholeRows (Shift+Space) makes the selected rows whole rows',
                size: [10, 10],
                steps: [drag(cell(2, 2), [3, 3]), m => m.selectWholeRows()],
                expected: { rows: [span(2, 3)], cols: [span(1, 10)], rowsAll: false, colsAll: true, anchor: at(2, 2), active: at(3, 3) }
            },
            {
                name: 'selectWholeColumns (Ctrl+Space) makes the selected columns whole columns',
                size: [10, 10],
                steps: [drag(cell(2, 2), [3, 3]), m => m.selectWholeColumns()],
                expected: { rows: [span(1, 10)], cols: [span(2, 3)], rowsAll: true, colsAll: false, anchor: at(2, 2), active: at(3, 3) }
            },
            {
                name: 'selectWholeRows with nothing selected uses the active cell\'s row, so it still works after a Ctrl+click emptied the selection',
                size: [10, 10],
                steps: [click(cell(2, 4)), ctrlClick(cell(2, 4)), m => m.selectWholeRows()],
                expected: { rows: [span(2, 2)], cols: [span(1, 10)], rowsAll: false, colsAll: true, anchor: at(2, 4), active: at(2, 4) }
            },
            {
                name: 'selectWholeColumns with nothing selected uses the active cell\'s column',
                size: [10, 10],
                steps: [click(cell(2, 4)), ctrlClick(cell(2, 4)), m => m.selectWholeColumns()],
                expected: { rows: [span(1, 10)], cols: [span(4, 4)], rowsAll: true, colsAll: false, anchor: at(2, 4), active: at(2, 4) }
            }
        ])
    })

    // Rules that hold across every operation
    suite('model-wide rules', () => {
        // Deciding per axis would add the rows (row 5 is selected) and remove the columns (column 1 isn't)
        test('one add-or-remove decision per action: a Ctrl/Cmd+Shift gesture whose anchor row and column disagree removes on both axes', () => {
            // Setup: Ctrl+clicking row header 5 leaves the anchor at (5,1), where row 5 is selected but column 1 isn't
            const model = builtModel([10, 10])
            click(cell(2, 2))(model)
            ctrlClick(rowHead(5, 1))(model)

            // Exercise
            ctrlShiftClick(cell(7, 3))(model)

            // Verify
            expect(view(model)).to.deep.equal(EMPTY_AT(at(7, 3), at(5, 1)))
        })

        test('resetToFirstCell makes (1,1) the active cell, the anchor and the only selected cell', () => {
            // Setup
            const model = builtModel([10, 10])
            drag(cell(3, 3), [6, 6])(model)

            // Exercise
            model.resetToFirstCell()

            // Verify
            expect(view(model)).to.deep.equal({ rows: [span(1, 1)], cols: [span(1, 1)], rowsAll: false, colsAll: false, anchor: at(1, 1), active: at(1, 1) })
        })

        test('an empty variable has no active cell and ignores gestures and keys', () => {
            // Setup
            const model = new GridSelectionModel()
            model.setDimensions(0, 5)

            // Exercise
            model.resetToFirstCell()
            click(cell(1, 1))(model)
            model.selectAllCells()

            // Verify
            expect(model.getActive()).to.be.null
            expect(model.isEmpty()).to.equal(true)
            expect(model.isGestureActive()).to.equal(false)
        })

        test('a size change during a drag ends the drag and keeps its result, clipped', () => {
            // Setup
            const model = builtModel([10, 10])
            model.beginReplace(cell(2, 2))
            model.moveGestureTo(8, 8)

            // Exercise
            model.setDimensions(5, 10)

            // Verify
            expect(model.isGestureActive()).to.equal(false)
            expect(view(model)).to.deep.equal({ rows: [span(2, 5)], cols: [span(2, 8)], rowsAll: false, colsAll: false, anchor: at(2, 2), active: at(5, 8) })
        })

        test('setDimensions: a whole-column selection stays whole when the variable grows', () => {
            // Setup
            const model = builtModel([10, 10])
            click(colHead(3, 1))(model)

            // Exercise
            model.setDimensions(20, 10)

            // Verify
            expect(model.getRows().isAll()).to.equal(true)
            expect(model.getRows().getIntervals()).to.deep.equal([span(1, 20)])
        })

        test('isSingleCell and getSelectedSize count selected rows x selected columns', () => {
            // Setup
            const model = builtModel([10, 10])
            click(cell(2, 2))(model)
            const singleBefore = model.isSingleCell()

            // Exercise
            ctrlClick(cell(5, 6))(model)

            // Verify
            expect(singleBefore).to.equal(true)
            expect(model.isSingleCell()).to.equal(false)
            expect(model.getSelectedSize()).to.deep.equal([2, 2])
            expect(model.isSelected(5, 2)).to.equal(true)
            expect(model.isSelected(3, 2)).to.equal(false)
        })

        test('isGestureActive is true from the press until the release', () => {
            // Setup
            const model = builtModel([10, 10])

            // Exercise
            model.beginReplace(cell(2, 2))
            const duringPress = model.isGestureActive()
            model.endGesture()

            // Verify
            expect(duringPress).to.equal(true)
            expect(model.isGestureActive()).to.equal(false)
        })
    })

    // Select by index replaces the selection with a parsed expression
    suite('select by expression', () => {
        const byExpression = (rows: AxisSpec, cols: AxisSpec): Step => m => m.selectByExpression(rows, cols)
        const intervals = (...pairs: Array<[number, number]>): AxisSpec => ({ kind: 'intervals', intervals: pairs.map(([start, end]) => ({ start, end })) })

        runCases([
            {
                name: 'gaps on both axes; the anchor and active cell go to the top-left selected cell',
                size: [10, 10],
                steps: [byExpression(intervals([3, 5], [8, 8]), intervals([2, 2], [6, 7]))],
                expected: { rows: [span(3, 5), span(8, 8)], cols: [span(2, 2), span(6, 7)], rowsAll: false, colsAll: false, anchor: at(3, 2), active: at(3, 2) }
            },
            {
                name: 'a typed : selects the whole axis as "all" (A5), with the anchor on position 1',
                size: [10, 10],
                steps: [byExpression({ kind: 'all' }, intervals([4, 4]))],
                expected: { rows: [span(1, 10)], cols: [span(4, 4)], rowsAll: true, colsAll: false, anchor: at(1, 4), active: at(1, 4) }
            },
            {
                name: 'it replaces the earlier selection entirely',
                size: [10, 10],
                steps: [drag(cell(1, 1), [6, 6]), byExpression(intervals([9, 9]), intervals([9, 9]))],
                expected: { rows: [span(9, 9)], cols: [span(9, 9)], rowsAll: false, colsAll: false, anchor: at(9, 9), active: at(9, 9) }
            },
            {
                name: 'it is a plain action, so the next Shift extension keeps its anchor even after a Ctrl gesture',
                size: [10, 10],
                steps: [ctrlDrag(cell(5, 5), [6, 6]), byExpression(intervals([2, 3]), intervals([2, 2])), keyExtend(4, 2)],
                expected: { rows: [span(2, 4)], cols: [span(2, 2)], rowsAll: false, colsAll: false, anchor: at(2, 2), active: at(4, 2) }
            }
        ])
    })

    // Ctrl+. moves the anchor round the corners without changing what is selected
    suite('rotate anchor', () => {
        const rotate: Step = m => m.rotateAnchor()

        runCases([
            {
                name: 'first press on a block: anchor to the top-right, active to the bottom-left',
                size: [10, 10],
                steps: [drag(cell(2, 2), [5, 4]), rotate],
                expected: { rows: [span(2, 5)], cols: [span(2, 4)], rowsAll: false, colsAll: false, anchor: at(2, 4), active: at(5, 2) }
            },
            {
                name: 'second press on a block: anchor bottom-right, active top-left; Shift+Up then grows the top edge',
                size: [10, 10],
                steps: [drag(cell(2, 2), [5, 4]), rotate, rotate, keyExtend(1, 2)],
                expected: { rows: [span(1, 5)], cols: [span(2, 4)], rowsAll: false, colsAll: false, anchor: at(5, 4), active: at(1, 2) }
            },
            {
                name: 'four presses go clockwise all the way round, back to the start',
                size: [10, 10],
                steps: [drag(cell(2, 2), [5, 4]), rotate, rotate, rotate, rotate],
                expected: { rows: [span(2, 5)], cols: [span(2, 4)], rowsAll: false, colsAll: false, anchor: at(2, 2), active: at(5, 4) }
            },
            {
                name: 'an anchor that is not on a corner moves to the top-left first',
                size: [10, 10],
                steps: [drag(cell(1, 1), [5, 5]), ctrlClick(cell(3, 3)), rotate],
                expected: { rows: [span(1, 2), span(4, 5)], cols: [span(1, 2), span(4, 5)], rowsAll: false, colsAll: false, anchor: at(1, 1), active: at(5, 5) }
            },
            {
                name: 'a single row alternates between its two ends',
                size: [10, 10],
                steps: [drag(cell(3, 2), [3, 5]), rotate, rotate],
                expected: { rows: [span(3, 3)], cols: [span(2, 5)], rowsAll: false, colsAll: false, anchor: at(3, 2), active: at(3, 5) }
            },
            {
                name: 'a single row, one press: anchor to the other end',
                size: [10, 10],
                steps: [drag(cell(3, 2), [3, 5]), rotate],
                expected: { rows: [span(3, 3)], cols: [span(2, 5)], rowsAll: false, colsAll: false, anchor: at(3, 5), active: at(3, 2) }
            },
            {
                name: 'a whole column uses rows 1 and N as its ends and stays "all"',
                size: [10, 10],
                steps: [click(colHead(2, 1)), rotate],
                expected: { rows: [span(1, 10)], cols: [span(2, 2)], rowsAll: true, colsAll: false, anchor: at(10, 2), active: at(1, 2) }
            },
            {
                name: 'with gaps, the next Shift extension drops them and keeps the rotated anchor',
                size: [10, 10],
                steps: [click(cell(1, 2)), ctrlClick(cell(3, 2)), ctrlClick(cell(5, 2)), rotate, keyExtend(4, 2)],
                expected: { rows: [span(1, 4)], cols: [span(2, 2)], rowsAll: false, colsAll: false, anchor: at(1, 2), active: at(4, 2) }
            }
        ])

        test('a single cell has nothing to rotate, so nothing changes', () => {
            // Setup
            const model = builtModel([10, 10])
            click(cell(4, 4))(model)
            const versionBefore = model.getVersion()

            // Exercise
            model.rotateAnchor()

            // Verify
            expect(model.getVersion()).to.equal(versionBefore)
            expect(model.getAnchor()).to.deep.equal(at(4, 4))
        })

        test('an empty selection has no corners, so nothing changes', () => {
            // Setup
            const model = builtModel([10, 10])
            click(cell(4, 4))(model)
            ctrlClick(cell(4, 4))(model)
            const versionBefore = model.getVersion()

            // Exercise
            model.rotateAnchor()

            // Verify
            expect(model.getVersion()).to.equal(versionBefore)
        })
    })

    // applyState carries a selection through a resize or restores a saved one. Each case
    // captures the state on one grid size and applies it on another
    suite('state across sizes', () => {
        const stateCases: ReadonlyArray<{ readonly name: string, readonly from: [number, number], readonly steps: readonly Step[], readonly to: [number, number], readonly expected: SelectionView }> = [
            {
                name: 'the same size round-trips gaps, "all" and the anchor and active cell exactly',
                from: [10, 10],
                steps: [click(colHead(2, 1)), ctrlClick(colHead(5, 3))],
                to: [10, 10],
                expected: { rows: [span(1, 10)], cols: [span(2, 2), span(5, 5)], rowsAll: true, colsAll: false, anchor: at(3, 5), active: at(3, 5) }
            },
            {
                name: 'shrinking clips ranges and keeps an anchor and active cell that still exist',
                from: [10, 10],
                steps: [drag(cell(2, 2), [8, 4])],
                to: [5, 10],
                expected: { rows: [span(2, 5)], cols: [span(2, 4)], rowsAll: false, colsAll: false, anchor: at(2, 2), active: at(5, 4) }
            },
            {
                name: 'rows {2-4, 10-12}, active (11,3), shrink to 9 rows → active (4,3), the nearest selected position per axis',
                from: [12, 5],
                // drag rows 2-4, Ctrl+drag rows 10-12, then Ctrl+Shift+click (11,3), which keeps the selection
                // (the anchor (10,3) is selected, so it adds what is already there) and moves the active cell
                steps: [drag(cell(2, 3), [4, 3]), ctrlDrag(cell(10, 3), [12, 3]), ctrlShiftClick(cell(11, 3))],
                to: [9, 5],
                expected: { rows: [span(2, 4)], cols: [span(3, 3)], rowsAll: false, colsAll: false, anchor: at(4, 3), active: at(4, 3) }
            },
            {
                name: 'applyState: a whole-column selection stays whole when the variable grows',
                from: [10, 10],
                steps: [click(colHead(3, 1))],
                to: [20, 10],
                expected: { rows: [span(1, 20)], cols: [span(3, 3)], rowsAll: true, colsAll: false, anchor: at(1, 3), active: at(1, 3) }
            },
            {
                name: 'a selection with nothing left after the resize becomes (1,1)',
                from: [10, 10],
                steps: [drag(cell(8, 8), [9, 9])],
                to: [5, 5],
                expected: { rows: [span(1, 1)], cols: [span(1, 1)], rowsAll: false, colsAll: false, anchor: at(1, 1), active: at(1, 1) }
            },
            {
                name: 'an empty selection stays empty, with only the active cell moved into range',
                from: [10, 10],
                steps: [click(cell(8, 8)), ctrlClick(cell(8, 8))],
                to: [5, 5],
                expected: EMPTY_AT(at(5, 5), at(5, 5))
            }
        ]

        for (const c of stateCases) {
            test(c.name, () => {
                // Setup
                const source = builtModel(c.from)
                for (const step of c.steps) step(source)
                const state = source.toState()
                const target = builtModel(c.to)

                // Exercise
                target.applyState(state)

                // Verify
                expect(view(target)).to.deep.equal(c.expected)
            })
        }

        test('applying a state counts as a change and ends any running gesture', () => {
            // Setup
            const model = builtModel([10, 10])
            const state = model.toState()
            model.beginReplace(cell(4, 4))
            const versionBefore = model.getVersion()

            // Exercise
            model.applyState(state)

            // Verify
            expect(model.isGestureActive()).to.equal(false)
            expect(model.getVersion()).to.be.greaterThan(versionBefore)
        })
    })

    // getLastAction feeds the spoken summary used for more than 5 ranges, which names what the last change did;
    // a Ctrl/Cmd gesture reports whether it added or removed, which only the model knows
    suite('last action', () => {
        const actionCases: ReadonlyArray<{ readonly name: string, readonly steps: readonly Step[], readonly expected: SelectionAction }> = [
            { name: 'a plain click replaces', steps: [click(cell(2, 2))], expected: 'replace' },
            { name: 'arrow navigation replaces', steps: [keySelect(3, 3)], expected: 'replace' },
            { name: 'Shift+click extends', steps: [shiftClick(cell(3, 3))], expected: 'extend' },
            { name: 'Shift+Arrow extends', steps: [keyExtend(2, 2)], expected: 'extend' },
            { name: 'Ctrl+click on an unselected cell adds', steps: [ctrlClick(cell(4, 4))], expected: 'toggleAdd' },
            { name: 'Ctrl+click on a selected cell removes', steps: [drag(cell(1, 1), [3, 3]), ctrlClick(cell(2, 2))], expected: 'toggleRemove' },
            { name: 'Ctrl+Shift+click with the anchor selected adds', steps: [ctrlShiftClick(cell(4, 4))], expected: 'toggleAdd' },
            { name: 'select all', steps: [m => m.selectAllCells()], expected: 'selectAll' },
            { name: 'Shift+Space', steps: [m => m.selectWholeRows()], expected: 'wholeRows' },
            { name: 'Ctrl+Space', steps: [m => m.selectWholeColumns()], expected: 'wholeColumns' },
            { name: 'a right-click acting as a click replaces', steps: [m => m.pressSecondary(cell(5, 5))], expected: 'replace' }
        ]

        for (const c of actionCases) {
            test(c.name, () => {
                // Setup
                const model = builtModel([10, 10])

                // Exercise
                for (const step of c.steps) step(model)

                // Verify
                expect(model.getLastAction()).to.equal(c.expected)
            })
        }
    })

    // getVersion lets callers skip work when nothing changed, so it must move exactly when the selection does
    suite('version', () => {
        test('the version increases on every change', () => {
            // Setup
            const model = builtModel([10, 10])
            const versions: number[] = [model.getVersion()]

            // Exercise
            click(cell(2, 2))(model)
            versions.push(model.getVersion())
            model.extendActiveTo({ row: 3, col: 3 })
            versions.push(model.getVersion())
            model.selectAllCells()
            versions.push(model.getVersion())

            // Verify
            expect(versions[1]).to.be.greaterThan(versions[0])
            expect(versions[2]).to.be.greaterThan(versions[1])
            expect(versions[3]).to.be.greaterThan(versions[2])
        })

        test('the version stays the same on a query or a drag move that stays on the same cell', () => {
            // Setup
            const model = builtModel([10, 10])
            model.beginReplace(cell(2, 2))
            model.moveGestureTo(4, 4)
            const before = model.getVersion()

            // Exercise
            model.getActive()
            model.isSelected(3, 3)
            model.moveGestureTo(4, 4)

            // Verify
            expect(model.getVersion()).to.equal(before)
        })

        test('a header drag move to another column of the same row does not count as a change', () => {
            // Setup
            const model = builtModel([10, 10])
            model.beginReplace(rowHead(2, 1))
            model.moveGestureTo(4, 1)
            const before = model.getVersion()

            // Exercise
            model.moveGestureTo(4, 9)

            // Verify
            expect(model.getVersion()).to.equal(before)
        })
    })

    // The snapshot replaces per-cell model queries during render; its neighbour flags draw block edges
    suite('snapshot', () => {
        test('one entry per rendered position, with the neighbours just outside the window', () => {
            // Setup
            const model = builtModel([10, 10])
            drag(cell(4, 2), [6, 3])(model)

            // Exercise
            const snapshot = model.snapshot({
                rows: { positions: [3, 4, 5], before: 2, after: 6 },
                cols: { positions: [1, 2], before: null, after: 3 }
            })

            // Verify
            expect(snapshot.rows).to.deep.equal({ selected: [false, true, true], beforeSelected: false, afterSelected: true, all: false })
            expect(snapshot.cols).to.deep.equal({ selected: [false, true], beforeSelected: false, afterSelected: true, all: false })
            expect(snapshot.active).to.deep.equal(at(6, 3))
            expect(snapshot.activeSelected).to.equal(true)
        })

        // The active-cell proxy reads activeSelected because the active cell may be outside the window
        test('activeSelected is reported even when the active cell is outside the window', () => {
            // Setup
            const model = builtModel([100, 10])
            click(cell(90, 5))(model)

            // Exercise
            const snapshot = model.snapshot({
                rows: { positions: [1, 2, 3], before: null, after: 4 },
                cols: { positions: [1, 2], before: null, after: 3 }
            })

            // Verify
            expect(snapshot.rows.selected).to.deep.equal([false, false, false])
            expect(snapshot.active).to.deep.equal(at(90, 5))
            expect(snapshot.activeSelected).to.equal(true)
        })

        test('at the grid edges the missing neighbours count as unselected', () => {
            // Setup
            const model = builtModel([2, 2])
            model.selectAllCells()

            // Exercise
            const snapshot = model.snapshot({
                rows: { positions: [1, 2], before: null, after: null },
                cols: { positions: [1, 2], before: null, after: null }
            })

            // Verify
            expect(snapshot.rows).to.deep.equal({ selected: [true, true], beforeSelected: false, afterSelected: false, all: true })
            expect(snapshot.cols).to.deep.equal({ selected: [true, true], beforeSelected: false, afterSelected: false, all: true })
        })

        test('an empty selection snapshots as nothing selected but still reports the active cell', () => {
            // Setup
            const model = builtModel([5, 5])
            click(cell(2, 2))(model)
            ctrlClick(cell(2, 2))(model)

            // Exercise
            const snapshot = model.snapshot({
                rows: { positions: [1, 2, 3], before: null, after: 4 },
                cols: { positions: [1, 2, 3], before: null, after: 4 }
            })

            // Verify
            expect(snapshot.rows.selected).to.deep.equal([false, false, false])
            expect(snapshot.cols.selected).to.deep.equal([false, false, false])
            expect(snapshot.active).to.deep.equal(at(2, 2))
            expect(snapshot.activeSelected).to.equal(false)
        })
    })
})
