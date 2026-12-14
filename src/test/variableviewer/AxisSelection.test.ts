// Copyright 2026 The MathWorks, Inc.

// Unit tests for AxisSelection, the 1-D container behind every row and column selection.
// Range handling is checked only through the public methods, because the range helpers are private.
// Behaviour rules are written as typed case arrays and run with one loop each.

import { expect } from 'chai'
import { AxisSelection, Interval } from '../../variableviewer/grid/AxisSelection'
import { AxisSelectionState } from '../../variableviewer/types'

type AxisStep = (axis: AxisSelection) => void

interface IntervalCase {
    readonly name: string
    readonly length: number
    readonly steps: readonly AxisStep[]
    readonly expected: readonly Interval[]
}

interface AllFlagCase {
    readonly name: string
    readonly step: AxisStep
    readonly expectedAll: boolean
    readonly expectedIntervals: readonly Interval[]
}

/** Builds an axis of the given length with the steps applied in order. */
function axisAfter (length: number, steps: readonly AxisStep[]): AxisSelection {
    const axis = new AxisSelection()
    axis.setLength(length)
    for (const step of steps) step(axis)
    return axis
}

suite('AxisSelection', () => {
    // Range handling: merging, splitting, ordering and clipping, all through the public mutators
    const intervalCases: readonly IntervalCase[] = [
        {
            name: 'touching ranges merge, so [1,3] + [4,6] is stored as one range and never as two adjacent ones',
            length: 10,
            steps: [a => a.addRange(1, 3), a => a.addRange(4, 6)],
            expected: [{ start: 1, end: 6 }]
        },
        {
            name: 'overlapping ranges merge into their union',
            length: 10,
            steps: [a => a.addRange(1, 4), a => a.addRange(3, 8)],
            expected: [{ start: 1, end: 8 }]
        },
        {
            name: 'disjoint ranges stay separate and sorted, whatever order they were added in',
            length: 10,
            steps: [a => a.addRange(7, 9), a => a.addRange(1, 3)],
            expected: [{ start: 1, end: 3 }, { start: 7, end: 9 }]
        },
        {
            name: 'a range that bridges two others merges all three, as a Ctrl+drag across a gap does',
            length: 10,
            steps: [a => a.addRange(1, 2), a => a.addRange(6, 7), a => a.addRange(3, 5)],
            expected: [{ start: 1, end: 7 }]
        },
        {
            name: 'addRange accepts its ends in either order, because a drag can go backwards',
            length: 10,
            steps: [a => a.addRange(5, 2)],
            expected: [{ start: 2, end: 5 }]
        },
        {
            name: 'removing from the middle splits a range in two (Ctrl+click inside a block)',
            length: 10,
            steps: [a => a.addRange(1, 10), a => a.removeRange(4, 6)],
            expected: [{ start: 1, end: 3 }, { start: 7, end: 10 }]
        },
        {
            name: 'removeRange accepts its ends in either order',
            length: 10,
            steps: [a => a.addRange(1, 10), a => a.removeRange(6, 4)],
            expected: [{ start: 1, end: 3 }, { start: 7, end: 10 }]
        },
        {
            name: 'removing across several ranges trims the outer ones and drops those in between',
            length: 12,
            steps: [a => a.addRange(1, 3), a => a.addRange(5, 7), a => a.addRange(9, 11), a => a.removeRange(2, 10)],
            expected: [{ start: 1, end: 1 }, { start: 11, end: 11 }]
        },
        {
            name: 'removing exactly one range leaves the others untouched',
            length: 10,
            steps: [a => a.addRange(1, 3), a => a.addRange(5, 7), a => a.removeRange(5, 7)],
            expected: [{ start: 1, end: 3 }]
        },
        {
            name: 'removing positions that are not selected changes nothing',
            length: 10,
            steps: [a => a.addRange(1, 3), a => a.removeRange(5, 7)],
            expected: [{ start: 1, end: 3 }]
        },
        {
            name: 'positions past the end are dropped, so a stale position from before a resize cannot be stored',
            length: 10,
            steps: [a => a.addRange(8, 15)],
            expected: [{ start: 8, end: 10 }]
        },
        {
            name: 'a range entirely outside the axis is ignored',
            length: 10,
            steps: [a => a.addRange(11, 12), a => a.addRange(0, -3)],
            expected: []
        },
        {
            name: 'selectSpan drops earlier ranges, because Shift without Ctrl/Cmd replaces the selection',
            length: 10,
            steps: [a => a.addRange(1, 2), a => a.addRange(8, 9), a => a.selectSpan(6, 4)],
            expected: [{ start: 4, end: 6 }]
        },
        {
            name: 'selectOnly leaves just that position (plain click or arrow)',
            length: 10,
            steps: [a => a.addRange(1, 5), a => a.addRange(7, 9), a => a.selectOnly(3)],
            expected: [{ start: 3, end: 3 }]
        },
        {
            name: 'setLength drops ranges past the new end and trims the one it cuts through',
            length: 10,
            steps: [a => a.addRange(2, 3), a => a.addRange(5, 7), a => a.addRange(9, 10), a => a.setLength(6)],
            expected: [{ start: 2, end: 3 }, { start: 5, end: 6 }]
        },
        {
            name: 'clearPositions leaves nothing selected',
            length: 10,
            steps: [a => a.addRange(1, 3), a => a.clearPositions()],
            expected: []
        }
    ]

    for (const c of intervalCases) {
        test(c.name, () => {
            // Exercise
            const axis = axisAfter(c.length, c.steps)

            // Verify
            expect(axis.getIntervals()).to.deep.equal(c.expected)
            expect(axis.isAll()).to.be.false
        })
    }

    // Lookup: a binary search over the ranges must agree with the ranges at every boundary
    test('contains is true inside and on the ends of each range, and false in gaps and outside the axis', () => {
        // Setup
        const axis = axisAfter(12, [a => a.addRange(2, 4), a => a.addRange(8, 10)])
        const probes: ReadonlyArray<[number, boolean]> = [
            [0, false], [1, false], [2, true], [3, true], [4, true], [5, false],
            [7, false], [8, true], [10, true], [11, false], [13, false]
        ]

        // Exercise
        const results = probes.map(([index]) => [index, axis.contains(index)])

        // Verify
        expect(results).to.deep.equal(probes)
    })

    test('count adds up every selected position across ranges', () => {
        // Setup
        const axis = axisAfter(12, [a => a.addRange(1, 3), a => a.addRange(7, 10)])

        // Exercise
        const total = axis.count()

        // Verify
        expect(total).to.equal(7)
    })

    // The "all" flag marks a whole-axis selection: which operations keep it and which clear it.
    // Each case starts from a whole-axis selection on 10 positions.
    const allFlagCases: readonly AllFlagCase[] = [
        {
            name: 'selectAll sets "all", reported as one range over the current length',
            step: () => {},
            expectedAll: true,
            expectedIntervals: [{ start: 1, end: 10 }]
        },
        {
            name: 'setLength keeps "all", so a whole column still covers every row after the variable grows',
            step: a => a.setLength(20),
            expectedAll: true,
            expectedIntervals: [{ start: 1, end: 20 }]
        },
        {
            name: 'setAnchorAndLead keeps "all", because moving the anchor does not change what is selected',
            step: a => a.setAnchorAndLead(3, 5),
            expectedAll: true,
            expectedIntervals: [{ start: 1, end: 10 }]
        },
        {
            name: 'selectOnly clears "all"',
            step: a => a.selectOnly(4),
            expectedAll: false,
            expectedIntervals: [{ start: 4, end: 4 }]
        },
        {
            name: 'selectSpan clears "all"',
            step: a => a.selectSpan(2, 3),
            expectedAll: false,
            expectedIntervals: [{ start: 2, end: 3 }]
        },
        {
            name: 'addRange clears "all" but keeps every position selected as an explicit range',
            step: a => a.addRange(3, 4),
            expectedAll: false,
            expectedIntervals: [{ start: 1, end: 10 }]
        },
        {
            name: 'after addRange on an "all" axis, positions added by growth are not selected',
            step: a => { a.addRange(3, 4); a.setLength(20) },
            expectedAll: false,
            expectedIntervals: [{ start: 1, end: 10 }]
        },
        {
            name: 'removeRange clears "all" and removes from the full range',
            step: a => a.removeRange(3, 4),
            expectedAll: false,
            expectedIntervals: [{ start: 1, end: 2 }, { start: 5, end: 10 }]
        },
        {
            name: 'clearPositions clears "all"',
            step: a => a.clearPositions(),
            expectedAll: false,
            expectedIntervals: []
        },
        {
            name: 'reset clears "all"',
            step: a => a.reset(),
            expectedAll: false,
            expectedIntervals: []
        },
        {
            name: 'applyState takes "all" from the state: an explicit state clears it',
            step: a => a.applyState({ all: false, intervals: [{ start: 2, end: 3 }], anchor: 2, lead: 3 }),
            expectedAll: false,
            expectedIntervals: [{ start: 2, end: 3 }]
        }
    ]

    for (const c of allFlagCases) {
        test(c.name, () => {
            // Setup
            const axis = axisAfter(10, [a => a.selectAll()])

            // Exercise
            c.step(axis)

            // Verify
            expect(axis.isAll()).to.equal(c.expectedAll)
            expect(axis.getIntervals()).to.deep.equal(c.expectedIntervals)
        })
    }

    test('an "all" axis contains every position up to its length and nothing beyond', () => {
        // Setup
        const axis = axisAfter(10, [a => a.selectAll()])

        // Exercise
        const inside = [1, 5, 10].map(i => axis.contains(i))
        const outside = [0, 11].map(i => axis.contains(i))

        // Verify
        expect(inside).to.deep.equal([true, true, true])
        expect(outside).to.deep.equal([false, false])
        expect(axis.count()).to.equal(10)
    })

    // Anchor and lead: which operations move them, since Shift ranges start from the anchor
    test('selectOnly makes the position both the anchor and the lead, as a plain click does', () => {
        // Setup
        const axis = axisAfter(10, [a => a.setAnchorAndLead(1, 2)])

        // Exercise
        axis.selectOnly(7)

        // Verify
        expect(axis.getAnchor()).to.equal(7)
        expect(axis.getLead()).to.equal(7)
    })

    test('range operations leave the anchor and lead to the caller, which sets them per gesture rule', () => {
        // Setup
        const axis = axisAfter(10, [a => a.selectOnly(5)])

        // Exercise
        axis.selectSpan(5, 8)
        axis.addRange(1, 2)
        axis.removeRange(6, 6)

        // Verify
        expect(axis.getAnchor()).to.equal(5)
        expect(axis.getLead()).to.equal(5)
    })

    test('selectAll keeps the anchor, so Ctrl+A does not lose the Shift-extend corner', () => {
        // Setup
        const axis = axisAfter(10, [a => a.selectOnly(4)])

        // Exercise
        axis.selectAll()

        // Verify
        expect(axis.getAnchor()).to.equal(4)
        expect(axis.getLead()).to.equal(4)
    })

    test('clearPositions keeps the anchor and lead, so an empty selection still has an active cell', () => {
        // Setup
        const axis = axisAfter(10, [a => a.selectOnly(4)])

        // Exercise
        axis.clearPositions()

        // Verify
        expect(axis.isEmpty()).to.be.true
        expect(axis.getAnchor()).to.equal(4)
        expect(axis.getLead()).to.equal(4)
    })

    test('reset removes the anchor and lead, as for an empty variable', () => {
        // Setup
        const axis = axisAfter(10, [a => a.selectOnly(4)])

        // Exercise
        axis.reset()

        // Verify
        expect(axis.isEmpty()).to.be.true
        expect(axis.getAnchor()).to.be.null
        expect(axis.getLead()).to.be.null
    })

    test('setLength clamps an anchor and lead past the new end, and keeps those still in range', () => {
        // Setup
        const axis = axisAfter(20, [a => a.addRange(1, 20), a => a.setAnchorAndLead(3, 15)])

        // Exercise
        axis.setLength(10)

        // Verify
        expect(axis.getAnchor()).to.equal(3)
        expect(axis.getLead()).to.equal(10)
    })

    test('setLength(0) leaves an empty axis with no anchor, even if it was "all"', () => {
        // Setup
        const axis = axisAfter(10, [a => a.selectOnly(2), a => a.selectAll()])

        // Exercise
        axis.setLength(0)

        // Verify
        expect(axis.isAll()).to.be.false
        expect(axis.isEmpty()).to.be.true
        expect(axis.getIntervals()).to.deep.equal([])
        expect(axis.getAnchor()).to.be.null
    })

    test('a new axis is empty and has no anchor', () => {
        // Exercise
        const axis = new AxisSelection()

        // Verify
        expect(axis.isEmpty()).to.be.true
        expect(axis.count()).to.equal(0)
        expect(axis.getAnchor()).to.be.null
        expect(axis.getLead()).to.be.null
    })

    // State: gestures restore their base from it on every move, and the view state saves it
    test('toState and applyState round-trip ranges, anchor and lead', () => {
        // Setup
        const source = axisAfter(10, [a => a.addRange(1, 2), a => a.addRange(5, 7), a => a.setAnchorAndLead(5, 7)])
        const target = axisAfter(10, [a => a.selectOnly(9)])

        // Exercise
        target.applyState(source.toState())

        // Verify
        expect(target.getIntervals()).to.deep.equal([{ start: 1, end: 2 }, { start: 5, end: 7 }])
        expect(target.getAnchor()).to.equal(5)
        expect(target.getLead()).to.equal(7)
        expect(target.isAll()).to.be.false
    })

    test('toState and applyState round-trip "all", which then follows the target length', () => {
        // Setup
        const source = axisAfter(10, [a => a.selectOnly(2), a => a.selectAll()])
        const target = axisAfter(30, [])

        // Exercise
        target.applyState(source.toState())

        // Verify
        expect(target.isAll()).to.be.true
        expect(target.getIntervals()).to.deep.equal([{ start: 1, end: 30 }])
        expect(target.getAnchor()).to.equal(2)
    })

    test('a captured state does not change when the axis is edited afterwards, so a gesture base stays fixed', () => {
        // Setup
        const axis = axisAfter(10, [a => a.addRange(1, 5)])
        const state = axis.toState()

        // Exercise
        axis.removeRange(2, 3)

        // Verify
        expect(state.intervals).to.deep.equal([{ start: 1, end: 5 }])
    })

    test('applyState normalizes unsorted, overlapping and out-of-range intervals instead of trusting them', () => {
        // Setup
        const axis = axisAfter(10, [])
        const state: AxisSelectionState = {
            all: false,
            intervals: [{ start: 8, end: 14 }, { start: 1, end: 3 }, { start: 2, end: 4 }],
            anchor: 12,
            lead: 1
        }

        // Exercise
        axis.applyState(state)

        // Verify
        expect(axis.getIntervals()).to.deep.equal([{ start: 1, end: 4 }, { start: 8, end: 10 }])
        expect(axis.getAnchor()).to.equal(10)
        expect(axis.getLead()).to.equal(1)
    })

    // When the data shrinks, an anchor or active position that no longer exists moves to the nearest
    // selected position, ties going to the lower one
    const nearestCases: ReadonlyArray<{ readonly name: string, readonly length: number, readonly steps: readonly AxisStep[], readonly probe: number, readonly expected: number | null }> = [
        { name: 'a selected position is its own nearest', length: 12, steps: [a => a.addRange(2, 4)], probe: 3, expected: 3 },
        { name: 'between two ranges, the closer one wins', length: 12, steps: [a => a.addRange(2, 4), a => a.addRange(10, 12)], probe: 8, expected: 10 },
        { name: 'an exact tie goes to the lower position', length: 12, steps: [a => a.addRange(2, 4), a => a.addRange(8, 9)], probe: 6, expected: 4 },
        { name: 'past the last range, the last selected position', length: 12, steps: [a => a.addRange(2, 4)], probe: 11, expected: 4 },
        { name: 'before the first range, the first selected position', length: 12, steps: [a => a.addRange(5, 6)], probe: 1, expected: 5 },
        { name: 'on an "all" axis, the position itself, clamped to the axis', length: 12, steps: [a => a.selectAll()], probe: 20, expected: 12 },
        { name: 'with nothing selected there is no nearest position', length: 12, steps: [], probe: 3, expected: null }
    ]

    for (const c of nearestCases) {
        test(`nearestSelected: ${c.name}`, () => {
            // Setup
            const axis = axisAfter(c.length, c.steps)

            // Exercise
            const nearest = axis.nearestSelected(c.probe)

            // Verify
            expect(nearest).to.equal(c.expected)
        })
    }
})
