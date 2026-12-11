// Copyright 2026 The MathWorks, Inc.

// Unit tests for the copy slice plan: runs keep requests few without fetching much waste,
// every slice stays within the cell and character budgets (MATLAB must stay far below its ~9 M character
// hang point), and assembly keeps exactly the selected cells in order.

import { expect } from 'chai'
import { Interval } from '../../variableviewer/grid/AxisSelection'
import {
    BLOCK_CELLS, BLOCK_CHARS, CopyBand, CopyPlanner, assembleBand, clipIntervals, mergeRuns
} from '../../variableviewer/copy/CopyPlan'
import { ResolvedCopySelection } from '../../variableviewer/copy/CopyTypes'

const iv = (start: number, end: number): Interval => ({ start, end })

function selection (rows: readonly Interval[], cols: readonly Interval[]): ResolvedCopySelection {
    return { varName: 'x', numRows: 10_000_000, numCols: 10_000_000, rows, cols }
}

function allBands (planner: CopyPlanner): CopyBand[] {
    const bands: CopyBand[] = []
    for (let band = planner.nextBand(); band != null; band = planner.nextBand()) bands.push(band)
    return bands
}

/** A slice whose cells name their own position, so assembly results can be checked by eye. */
function positionalSlice (startRow: number, startCol: number, numRows: number, numCols: number): string[][] {
    const out: string[][] = []
    for (let r = 0; r < numRows; r++) {
        const row: string[] = []
        for (let c = 0; c < numCols; c++) row.push(`${startRow + r},${startCol + c}`)
        out.push(row)
    }
    return out
}

suite('CopyPlan', () => {
    suite('mergeRuns', () => {
        test('a stepped selection becomes one run, not one request per position', () => {
            const stepped: Interval[] = []
            for (let i = 1; i <= 19999; i += 2) stepped.push(iv(i, i))
            const runs = mergeRuns(stepped)
            expect(runs).to.have.length(1)
            expect(runs[0].start).to.equal(1)
            expect(runs[0].end).to.equal(19999)
            expect(runs[0].selected).to.have.length(10000)
        })

        test('far-apart positions stay separate runs, so the gap between them is not fetched', () => {
            expect(mergeRuns([iv(1, 1), iv(50000, 50000)])).to.have.length(2)
        })

        test('a gap as large as the selected positions is still merged (at most half is waste)', () => {
            expect(mergeRuns([iv(1, 1), iv(4, 4)])).to.have.length(1)
        })

        test('a gap larger than the selected positions starts a new run', () => {
            expect(mergeRuns([iv(1, 1), iv(5, 5)])).to.have.length(2)
        })

        test('no intervals give no runs', () => {
            expect(mergeRuns([])).to.deep.equal([])
        })
    })

    suite('clipIntervals', () => {
        test('keeps only the parts inside the window', () => {
            expect(clipIntervals([iv(1, 3), iv(5, 9), iv(12, 12)], 2, 6)).to.deep.equal([iv(2, 3), iv(5, 6)])
        })
    })

    suite('CopyPlanner', () => {
        test('a small selection is one band with one slice', () => {
            const bands = allBands(new CopyPlanner(selection([iv(1, 200)], [iv(1, 100)]), 8))
            expect(bands).to.have.length(1)
            expect(bands[0].blocks).to.deep.equal([{ startRow: 1, startCol: 1, numRows: 200, numCols: 100 }])
        })

        test('every slice stays within both the cell and the character budget', () => {
            const charsPerCell = 8
            const bands = allBands(new CopyPlanner(selection([iv(1, 2000)], [iv(1, 100)]), charsPerCell))
            expect(bands.length).to.be.greaterThan(1)
            for (const band of bands) {
                for (const block of band.blocks) {
                    expect(block.numRows * block.numCols).to.be.at.most(BLOCK_CELLS)
                    expect(block.numRows * block.numCols * charsPerCell).to.be.at.most(BLOCK_CHARS)
                }
            }
        })

        test('wide text lowers the band height through the character budget, not just the cell budget', () => {
            const planner = new CopyPlanner(selection([iv(1, 1000)], [iv(1, 100)]), 50)
            expect(planner.currentBandRows).to.equal(Math.floor(BLOCK_CHARS / (100 * 50)))
        })

        test('a row wider than the budget is split by columns, so one huge row is never one slice', () => {
            const planner = new CopyPlanner(selection([iv(1, 1)], [iv(1, 2_000_000)]), 8)
            const bands = allBands(planner)
            expect(bands).to.have.length(1)
            expect(bands[0].blocks.length).to.be.greaterThan(1)
            for (const block of bands[0].blocks) expect(block.numCols * 8).to.be.at.most(BLOCK_CHARS)
            const covered = bands[0].blocks.reduce((sum, b) => sum + b.numCols, 0)
            expect(covered).to.equal(2_000_000)
        })

        test('bands start at a selected row, so a band is never spent fetching only a gap', () => {
            // 100,000 characters per cell gives 5-row bands; rows 1-3 and 8-10 merge into one run
            const bands = allBands(new CopyPlanner(selection([iv(1, 3), iv(8, 10)], [iv(1, 1)]), 100_000))
            expect(bands.map(b => [b.rows.start, b.rows.end])).to.deep.equal([[1, 5], [8, 10]])
            expect(bands.map(b => b.rows.selected)).to.deep.equal([[iv(1, 3)], [iv(8, 10)]])
        })

        test('shrinkBands halves the height of the bands still to come, after a slice came back oversized', () => {
            const planner = new CopyPlanner(selection([iv(1, 2000)], [iv(1, 100)]), 8)
            const before = planner.currentBandRows
            const first = planner.nextBand()
            planner.shrinkBands()
            const second = planner.nextBand()
            expect(first?.blocks[0].numRows).to.equal(before)
            expect(second?.blocks[0].numRows).to.equal(Math.floor(before / 2))
        })

        test('shrinkBands never goes below one row', () => {
            const planner = new CopyPlanner(selection([iv(1, 10)], [iv(1, 1)]), 8)
            for (let i = 0; i < 20; i++) planner.shrinkBands()
            expect(planner.currentBandRows).to.equal(1)
        })

        test('the selected rows of all bands add up to the total, so progress reaches exactly 100%', () => {
            const rows = [iv(1, 700), iv(900, 1800), iv(5000, 5000)]
            const planner = new CopyPlanner(selection(rows, [iv(1, 100)]), 8)
            const bands = allBands(planner)
            expect(bands.reduce((sum, b) => sum + b.selectedRows, 0)).to.equal(planner.totalSelectedRows)
            expect(planner.totalSelectedRows).to.equal(700 + 901 + 1)
        })
    })

    suite('assembleBand', () => {
        test('keeps only the selected rows and columns, in order', () => {
            // Rows 1-3 and 5 merge into run 1-5; columns 1 and 3 merge into run 1-3
            const planner = new CopyPlanner(selection([iv(1, 3), iv(5, 5)], [iv(1, 1), iv(3, 3)]), 8)
            const band = planner.nextBand()
            if (band == null) throw new Error('expected a band')
            const slices = band.blocks.map(b => positionalSlice(b.startRow, b.startCol, b.numRows, b.numCols))
            expect(assembleBand(band, planner.columnPieces, slices)).to.deep.equal([
                ['1,1', '1,3'], ['2,1', '2,3'], ['3,1', '3,3'], ['5,1', '5,3']
            ])
        })

        test('joins column pieces of a band into whole rows', () => {
            const planner = new CopyPlanner(selection([iv(1, 1)], [iv(1, 200_000)]), 80)
            const band = planner.nextBand()
            if (band == null) throw new Error('expected a band')
            const slices = band.blocks.map(b => positionalSlice(b.startRow, b.startCol, b.numRows, b.numCols))
            const rows = assembleBand(band, planner.columnPieces, slices)
            expect(rows).to.have.length(1)
            expect(rows[0]).to.have.length(200_000)
            expect(rows[0][199_999]).to.equal('1,200000')
        })

        test('a slice with missing rows fails rather than copying a short block, for example after the variable shrank', () => {
            const planner = new CopyPlanner(selection([iv(1, 10)], [iv(1, 2)]), 8)
            const band = planner.nextBand()
            if (band == null) throw new Error('expected a band')
            expect(() => assembleBand(band, planner.columnPieces, [positionalSlice(1, 1, 4, 2)])).to.throw()
        })

        test('a slice with missing columns fails too', () => {
            const planner = new CopyPlanner(selection([iv(1, 2)], [iv(1, 3)]), 8)
            const band = planner.nextBand()
            if (band == null) throw new Error('expected a band')
            expect(() => assembleBand(band, planner.columnPieces, [positionalSlice(1, 1, 2, 2)])).to.throw()
        })
    })
})
