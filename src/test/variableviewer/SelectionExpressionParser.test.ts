// Copyright 2026 The MathWorks, Inc.

// Unit tests for SelectionExpressionParser, which reads a typed select-by-index expression. The accepted
// forms and the error messages are tested as typed case arrays against a 10 x 8 variable
// named x. The round trip checks the property both the pre-fill and the status bar rely on: parsing the
// formatter's full expression gives back exactly the same selection.

import { expect } from 'chai'
import { AxisSelection, AxisSpec } from '../../variableviewer/grid/AxisSelection'
import { parseSelectionExpression, MAX_EXPRESSION_INTERVALS } from '../../variableviewer/grid/SelectionExpressionParser'
import { formatFullExpression } from '../../variableviewer/grid/SelectionFormatter'
import { selectionExpressionErrorMessage } from '../../variableviewer/SelectionExpressionMessages'

const ALL: AxisSpec = { kind: 'all' }

function ranges (...pairs: Array<[number, number]>): AxisSpec {
    return { kind: 'intervals', intervals: pairs.map(([start, end]) => ({ start, end })) }
}

suite('SelectionExpressionParser', () => {
    // Accepted forms: positions, ranges, steps, end, :, and bracketed lists
    const acceptCases: ReadonlyArray<{ readonly name: string, readonly text: string, readonly rows: AxisSpec, readonly cols: AxisSpec }> = [
        { name: ': is "all" on both axes', text: 'x(:,:)', rows: ALL, cols: ALL },
        { name: 'the x(…) wrapper is optional', text: '1:3, 2', rows: ranges([1, 3]), cols: ranges([2, 2]) },
        { name: 'spaces are allowed anywhere', text: '  x ( 2 , 3 )  ', rows: ranges([2, 2]), cols: ranges([3, 3]) },
        { name: 'end is the axis length on each axis', text: 'x(end, end)', rows: ranges([10, 10]), cols: ranges([8, 8]) },
        { name: 'end-k counts back from the end', text: 'x(end-2:end, 1)', rows: ranges([8, 10]), cols: ranges([1, 1]) },
        { name: 'end - k with spaces', text: 'x(end - 1, 2)', rows: ranges([9, 9]), cols: ranges([2, 2]) },
        { name: 'a stepped range gives separate positions', text: 'x(1:2:7, :)', rows: ranges([1, 1], [3, 3], [5, 5], [7, 7]), cols: ALL },
        { name: 'a negative step is normalized to ascending order', text: 'x(7:-2:1, 2)', rows: ranges([1, 1], [3, 3], [5, 5], [7, 7]), cols: ranges([2, 2]) },
        { name: 'a list mixes positions, ranges and end, separated by commas or spaces', text: 'x([1, 3:5, end], [2 4])', rows: ranges([1, 1], [3, 5], [10, 10]), cols: ranges([2, 2], [4, 4]) },
        { name: 'touching and repeated positions in a list merge', text: 'x([1,2,3,2], 1)', rows: ranges([1, 3]), cols: ranges([1, 1]) },
        { name: 'a typed 1:N stays a range, not "all"', text: 'x(1:10, 1)', rows: ranges([1, 10]), cols: ranges([1, 1]) },
        { name: 'a whole number written as 1e1 is accepted', text: 'x(1e1, 1)', rows: ranges([10, 10]), cols: ranges([1, 1]) }
    ]

    for (const c of acceptCases) {
        test(`accepts: ${c.name}`, () => {
            // Exercise
            const result = parseSelectionExpression(c.text, 'x', 10, 8)

            // Verify
            expect(result).to.deep.equal({ ok: true, rows: c.rows, cols: c.cols })
        })
    }

    // Rejected input and its message: each names what to fix
    const rejectCases: ReadonlyArray<{ readonly name: string, readonly text: string, readonly message: string }> = [
        { name: 'one subscript (linear indexing)', text: 'x(5)', message: 'Use two indices, rows and columns, for example x(1:5,:)' },
        { name: 'three subscripts', text: 'x(1,2,3)', message: 'Use two indices, rows and columns, for example x(1:5,:)' },
        { name: 'nothing typed', text: '', message: 'Use two indices, rows and columns, for example x(1:5,:)' },
        { name: 'a different variable name', text: 'y(1,2)', message: 'This expression is for y, not x' },
        { name: 'zero', text: 'x(0, 1)', message: 'Index must be a whole number from 1 to 10' },
        { name: 'a fraction', text: 'x(1.5, 1)', message: 'Index must be a whole number from 1 to 10' },
        { name: 'a negative position', text: 'x(-1, 1)', message: 'Index must be a whole number from 1 to 10' },
        { name: 'end-k before the first position', text: 'x(end-10, 1)', message: 'Index must be a whole number from 1 to 10' },
        { name: 'a zero step', text: 'x(1:0:5, 1)', message: 'Step can\'t be 0' },
        { name: 'an empty range', text: 'x(5:1, 1)', message: '5:1 is empty' },
        { name: 'a row outside the variable', text: 'x(11, 1)', message: 'Row 11 is outside x (10 rows)' },
        { name: 'a column outside the variable', text: 'x(1, 9)', message: 'Column 9 is outside x (8 columns)' },
        { name: 'column names', text: 'x(1, {\'Age\'})', message: 'Use row and column numbers, for example x([1,3:5],2)' },
        { name: 'a logical mask', text: 'x(true, 1)', message: 'Use row and column numbers, for example x([1,3:5],2)' },
        { name: ': inside a list', text: 'x([1, :], 1)', message: 'Use row and column numbers, for example x([1,3:5],2)' },
        { name: 'two positions without a list', text: 'x(1 3, 1)', message: 'Use row and column numbers, for example x([1,3:5],2)' }
    ]

    for (const c of rejectCases) {
        test(`rejects: ${c.name}`, () => {
            // Exercise
            const result = parseSelectionExpression(c.text, 'x', 10, 8)

            // Verify: the parser returns a code, and the host words it for the input box
            expect(result.ok).to.equal(false)
            if (result.ok) return
            expect(selectionExpressionErrorMessage(result.error, 'x')).to.equal(c.message)
        })
    }

    // The limit on separate ranges is inclusive; one more is rejected before anything large is built
    test(`accepts exactly ${MAX_EXPRESSION_INTERVALS} separate ranges and rejects one more`, () => {
        // Exercise
        const atLimit = parseSelectionExpression('x(1:2:19999, 1)', 'x', 30000, 1)
        const overLimit = parseSelectionExpression('x(1:2:20001, 1)', 'x', 30000, 1)

        // Verify
        expect(atLimit.ok && atLimit.rows.kind === 'intervals' && atLimit.rows.intervals.length).to.equal(MAX_EXPRESSION_INTERVALS)
        expect(overLimit.ok).to.equal(false)
        if (overLimit.ok) return
        expect(selectionExpressionErrorMessage(overLimit.error, 'x')).to.equal('Too many separate ranges (more than 10,000)')
    })

    // The pre-fill is the formatter's full expression; accepting it unchanged must not change the selection,
    // including the "all" flags
    const roundTrips: ReadonlyArray<{ readonly name: string, readonly rows: 'all' | ReadonlyArray<[number, number]>, readonly cols: 'all' | ReadonlyArray<[number, number]> }> = [
        { name: 'a single cell', rows: [[3, 3]], cols: [[2, 2]] },
        { name: 'a block', rows: [[2, 5]], cols: [[3, 4]] },
        { name: 'gaps on both axes', rows: [[1, 1], [3, 5], [9, 10]], cols: [[2, 2], [4, 8]] },
        { name: 'whole rows', rows: [[3, 4]], cols: 'all' },
        { name: 'whole columns', rows: 'all', cols: [[2, 2], [5, 5]] },
        { name: 'everything', rows: 'all', cols: 'all' },
        { name: 'an explicit range covering every row', rows: [[1, 10]], cols: [[1, 1]] }
    ]

    function axis (length: number, spec: 'all' | ReadonlyArray<[number, number]>): AxisSelection {
        const a = new AxisSelection()
        a.setLength(length)
        if (spec === 'all') {
            a.selectAll()
        } else {
            for (const [start, end] of spec) a.addRange(start, end)
        }
        return a
    }

    function specOf (a: AxisSelection): AxisSpec {
        return a.isAll() ? ALL : { kind: 'intervals', intervals: a.getIntervals() }
    }

    for (const c of roundTrips) {
        test(`round trip with the formatter: ${c.name}`, () => {
            // Setup
            const rows = axis(10, c.rows)
            const cols = axis(8, c.cols)
            const text = formatFullExpression('x', rows, cols)

            // Exercise
            const result = parseSelectionExpression(text, 'x', 10, 8)

            // Verify
            expect(result).to.deep.equal({ ok: true, rows: specOf(rows), cols: specOf(cols) })
        })
    }
})
