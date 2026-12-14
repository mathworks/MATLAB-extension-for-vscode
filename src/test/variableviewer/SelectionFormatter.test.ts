// Copyright 2026 The MathWorks, Inc.

// Unit tests for SelectionFormatter, which turns a selection into status bar text, the full indexing
// expression, and spoken text. The expected outputs are tested as typed case
// arrays; selections are built straight from AxisSelection and the expected strings are written out.

import { expect } from 'chai'
import { AxisSelection } from '../../variableviewer/grid/AxisSelection'
import { SelectionAction } from '../../variableviewer/grid/GridSelectionModel'
import {
    SelectionText, VariableKind, SPOKEN_RANGE_LIMIT,
    formatStatusText, formatFullExpression, formatSpokenSelection, formatCellLabel, formatSelectionDescription
} from '../../variableviewer/grid/SelectionFormatter'
import { MatlabCellCoord } from '../../variableviewer/types'

/** "all", or explicit [start, end] ranges. */
type AxisSpec = 'all' | ReadonlyArray<[number, number]>

function axis (length: number, spec: AxisSpec): AxisSelection {
    const a = new AxisSelection()
    a.setLength(length)
    if (spec === 'all') {
        a.selectAll()
    } else {
        for (const [start, end] of spec) a.addRange(start, end)
    }
    return a
}

function selection (size: [number, number], rows: AxisSpec, cols: AxisSpec, anchor: MatlabCellCoord | null, active: MatlabCellCoord | null): SelectionText {
    return { varName: 'x', rows: axis(size[0], rows), cols: axis(size[1], cols), anchor, active }
}

const at = (row: number, col: number): MatlabCellCoord => ({ row, col })

suite('SelectionFormatter', () => {
    // Status bar text, plus when a single selected cell shows its value instead
    const statusCases: ReadonlyArray<{ readonly name: string, readonly sel: SelectionText, readonly value: string | null, readonly expected: string }> = [
        {
            name: 'nothing selected is blank',
            sel: selection([10, 10], [], [], at(3, 2), at(3, 2)),
            value: '0.5',
            expected: ''
        },
        {
            name: 'exactly the active cell shows its value, as before multi-selection',
            sel: selection([10, 10], [[3, 3]], [[2, 2]], at(3, 2), at(3, 2)),
            value: '0.5',
            expected: 'x(3,2) = 0.5'
        },
        {
            name: 'exactly the active cell with its value not loaded shows no value',
            sel: selection([10, 10], [[3, 3]], [[2, 2]], at(3, 2), at(3, 2)),
            value: null,
            expected: 'x(3,2) = '
        },
        {
            name: 'one cell that is not the active cell shows no value, because the value shown would be the wrong cell\'s',
            sel: selection([10, 10], [[3, 3]], [[2, 2]], at(5, 5), at(5, 5)),
            value: '9',
            expected: '1×1  x(3,2)'
        },
        {
            name: 'a block shows the size first, then the expression',
            sel: selection([10, 10], [[2, 5]], [[3, 4]], at(2, 3), at(5, 4)),
            value: '1',
            expected: '4×2  x(2:5,3:4)'
        },
        {
            name: 'ranges with gaps use a bracketed list',
            sel: selection([10, 10], [[1, 1], [3, 5]], [[2, 2]], at(1, 2), at(5, 2)),
            value: '1',
            expected: '4×1  x([1,3:5],2)'
        },
        {
            name: 'whole columns use : for the rows',
            sel: selection([1000, 10], 'all', [[2, 2], [4, 4]], at(1, 2), at(1, 4)),
            value: '1',
            expected: '1000×2  x(:,[2,4])'
        },
        {
            name: 'whole rows use : for the columns',
            sel: selection([10, 10], [[3, 4]], 'all', at(3, 1), at(4, 1)),
            value: '1',
            expected: '2×10  x(3:4,:)'
        },
        {
            name: 'everything is x(:,:)',
            sel: selection([1000, 10], 'all', 'all', at(1, 1), at(1, 1)),
            value: '1',
            expected: '1000×10  x(:,:)'
        },
        {
            name: 'an explicit range covering every row is shown as 1:N, not :, because only "all" means whole',
            sel: selection([1000, 10], [[1, 1000]], [[2, 2]], at(1, 2), at(1000, 2)),
            value: '1',
            expected: '1000×1  x(1:1000,2)'
        }
    ]

    for (const c of statusCases) {
        test(`formatStatusText: ${c.name}`, () => {
            // Exercise
            const text = formatStatusText(c.sel, c.value)

            // Verify
            expect(text).to.equal(c.expected)
        })
    }

    // The full expression pre-fills select by index and becomes "Paste as expression" in Phase 2, so it
    // must never be shortened however many ranges there are
    test('formatFullExpression lists every range, uncut, and never uses end', () => {
        // Setup: 300 single rows, every other row of 600
        const ranges: Array<[number, number]> = Array.from({ length: 300 }, (_, i) => [2 * i + 1, 2 * i + 1])
        const sel = selection([600, 5], ranges, [[5, 5]], null, null)

        // Exercise
        const text = formatFullExpression('x', sel.rows, sel.cols)

        // Verify
        const expectedRows = Array.from({ length: 300 }, (_, i) => String(2 * i + 1)).join(',')
        expect(text).to.equal(`x([${expectedRows}],5)`)
        expect(text).to.not.include('end')
    })

    // Spoken text for screen readers
    const spokenCases: ReadonlyArray<{ readonly name: string, readonly sel: SelectionText, readonly kind: VariableKind, readonly action: SelectionAction, readonly expected: string }> = [
        {
            name: 'one block: corners and the total',
            sel: selection([10, 10], [[1, 5]], [[1, 5]], at(1, 1), at(5, 5)),
            kind: 'array',
            action: 'extend',
            expected: 'x range row 1 column 1 to row 5 column 5, 25 cells total'
        },
        {
            name: 'whole columns: "all rows" follows the "all" flag',
            sel: selection([1000, 10], 'all', [[3, 5]], at(1, 3), at(1, 5)),
            kind: 'array',
            action: 'replace',
            expected: 'x all rows, columns 3 to 5, 3000 cells total'
        },
        {
            name: 'one whole column says "column", singular',
            sel: selection([1000, 10], 'all', [[3, 3]], at(1, 3), at(1, 3)),
            kind: 'array',
            action: 'replace',
            expected: 'x all rows, column 3, 1000 cells total'
        },
        {
            name: 'whole rows',
            sel: selection([20, 10], [[3, 12]], 'all', at(3, 1), at(12, 1)),
            kind: 'array',
            action: 'wholeRows',
            expected: 'x rows 3 to 12, all columns, 100 cells total'
        },
        {
            name: 'everything, for an array',
            sel: selection([100, 100], 'all', 'all', at(1, 1), at(1, 1)),
            kind: 'array',
            action: 'selectAll',
            expected: 'x entire array, 10000 cells total'
        },
        {
            name: 'everything, for a table',
            sel: selection([50, 4], 'all', 'all', at(1, 1), at(1, 1)),
            kind: 'table',
            action: 'selectAll',
            expected: 'x entire table, 200 cells total'
        },
        {
            name: 'several blocks within the limit: a summary naming both axes',
            sel: selection([10, 10], [[1, 2], [5, 5]], [[1, 2], [4, 4]], at(5, 4), at(5, 4)),
            kind: 'array',
            action: 'toggleAdd',
            expected: 'x 9 cells selected across 4 ranges: rows 1 to 2 and 5, columns 1 to 2 and 4'
        },
        {
            name: 'an "all" axis counts as one listed range and is spoken as "all columns"',
            sel: selection([10, 10], [[1, 2], [5, 5]], 'all', at(5, 1), at(5, 1)),
            kind: 'array',
            action: 'toggleAdd',
            expected: 'x 30 cells selected across 2 ranges: rows 1 to 2 and 5, all columns'
        },
        {
            name: 'exactly 5 listed ranges still uses the summary; 3 row ranges x 2 column ranges is 6 blocks',
            sel: selection([10, 10], [[1, 1], [3, 3], [5, 5]], [[1, 1], [4, 4]], at(5, 4), at(5, 4)),
            kind: 'array',
            action: 'toggleAdd',
            expected: 'x 6 cells selected across 6 ranges: rows 1, 3 and 5, columns 1 and 4'
        },
        {
            name: '6 listed ranges describes the last action instead: an added cell',
            sel: selection([10, 10], [[1, 1], [3, 3], [5, 5]], [[1, 1], [4, 4], [6, 6]], at(5, 6), at(5, 6)),
            kind: 'array',
            action: 'toggleAdd',
            expected: 'x selected row 5 column 6. Total: 9 cells across 9 ranges'
        },
        {
            name: 'past the limit, a removal says "deselected" and names the block from the anchor to the active cell',
            sel: selection([10, 10], [[1, 1], [3, 3], [5, 5]], [[1, 1], [4, 4], [6, 6]], at(7, 7), at(8, 8)),
            kind: 'array',
            action: 'toggleRemove',
            expected: 'x deselected range row 7 column 7 to row 8 column 8. Total: 9 cells across 9 ranges'
        },
        {
            name: 'past the limit, Shift+Space says "selected whole rows"',
            sel: selection([10, 10], [[1, 1], [3, 3], [5, 5], [7, 7], [9, 10]], 'all', at(1, 1), at(1, 1)),
            kind: 'array',
            action: 'wholeRows',
            expected: 'x selected whole rows. Total: 60 cells across 5 ranges'
        },
        {
            name: 'past the limit, Ctrl+Space says "selected whole columns"',
            sel: selection([10, 10], 'all', [[1, 1], [3, 3], [5, 5], [7, 7], [9, 10]], at(1, 1), at(1, 1)),
            kind: 'array',
            action: 'wholeColumns',
            expected: 'x selected whole columns. Total: 60 cells across 5 ranges'
        },
        {
            name: 'past the limit, any other action names the anchor-to-active block, top-left first',
            sel: selection([10, 10], [[1, 1], [3, 3], [5, 5]], [[1, 1], [4, 4], [6, 6]], at(6, 6), at(5, 4)),
            kind: 'array',
            action: 'replace',
            expected: 'x selected range row 5 column 4 to row 6 column 6. Total: 9 cells across 9 ranges'
        }
    ]

    for (const c of spokenCases) {
        test(`formatSpokenSelection: ${c.name}`, () => {
            // Exercise
            const text = formatSpokenSelection(c.sel, c.kind, c.action)

            // Verify
            expect(text).to.equal(c.expected)
        })
    }

    test('the spoken range limit is 5 listed ranges', () => {
        // Verify: one named constant, as the design requires
        expect(SPOKEN_RANGE_LIMIT).to.equal(5)
    })

    test('formatCellLabel matches the grid\'s cell label format, loaded or not', () => {
        // Exercise
        const loaded = formatCellLabel('x', at(3, 2), '0.5')
        const loading = formatCellLabel('x', at(3, 2), null)

        // Verify
        expect(loaded).to.equal('x row 3 column 2 value 0.5')
        expect(loading).to.equal('x row 3 column 2 loading')
    })

    // Copy messages name the selection in words. The
    // variable name and cell count are left out, because the copy messages add their own wording around it
    const descriptionCases: ReadonlyArray<{ readonly name: string, readonly rows: AxisSpec, readonly cols: AxisSpec, readonly kind: VariableKind, readonly expected: string }> = [
        { name: 'the whole table', rows: 'all', cols: 'all', kind: 'table', expected: 'entire table' },
        { name: 'the whole array', rows: 'all', cols: 'all', kind: 'array', expected: 'entire array' },
        { name: 'one block', rows: [[3, 12]], cols: [[3, 5]], kind: 'array', expected: 'row 3 column 3 to row 12 column 5' },
        { name: 'one cell', rows: [[3, 3]], cols: [[2, 2]], kind: 'array', expected: 'row 3 column 2' },
        { name: 'whole columns', rows: 'all', cols: [[3, 5]], kind: 'array', expected: 'all rows, columns 3 to 5' },
        { name: 'whole rows', rows: [[3, 12]], cols: 'all', kind: 'array', expected: 'rows 3 to 12, all columns' },
        { name: 'gaps', rows: [[1, 1], [3, 5]], cols: [[2, 4]], kind: 'array', expected: 'rows 1 and 3 to 5, columns 2 to 4' },
        {
            name: 'too fragmented to list is summarised by size, so a notification never grows without bound',
            rows: [[1, 1], [3, 3], [5, 5], [7, 7]],
            cols: [[1, 1], [3, 3]],
            kind: 'array',
            expected: '8 cells in 8 ranges'
        }
    ]

    for (const c of descriptionCases) {
        test(`formatSelectionDescription: ${c.name}`, () => {
            expect(formatSelectionDescription(axis(20, c.rows), axis(20, c.cols), c.kind)).to.equal(c.expected)
        })
    }
})
