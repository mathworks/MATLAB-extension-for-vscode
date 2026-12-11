// Copyright 2026 The MathWorks, Inc.

// Unit tests for the copy size estimate and for reading a fully loaded selection out of the
// grid's cache. A real ChunkCache is used, so the tests also cover how copy reads it: sampling must not
// change which chunks are evicted, and a partly loaded selection must go to MATLAB as a whole, so
// loaded and fetched text are never mixed.

import { expect } from 'chai'
import { ChunkCache } from '../../variableviewer/grid/ChunkCache'
import { DEFAULT_CONFIG } from '../../variableviewer/grid/GridConfig'
import { Interval } from '../../variableviewer/grid/AxisSelection'
import { ResolvedCopySelection } from '../../variableviewer/copy/CopyTypes'
import { ESTIMATE_MARGIN, FALLBACK_CELL_CHARS, estimateCopyChars } from '../../variableviewer/copy/CopySizeEstimator'
import { readLoadedSelection } from '../../variableviewer/copy/LoadedSelection'

const iv = (start: number, end: number): Interval => ({ start, end })

function selection (rows: readonly Interval[], cols: readonly Interval[]): ResolvedCopySelection {
    return { varName: 'x', numRows: 1000, numCols: 1000, rows, cols }
}

/** A 0-based page of identical cell text, the shape the server sends. */
function page (startRow: number, startCol: number, numRows: number, numCols: number, text: string): { data: string[][], startRow: number, startCol: number } {
    const data: string[][] = []
    for (let r = 0; r < numRows; r++) data.push(new Array<string>(numCols).fill(text))
    return { data, startRow, startCol }
}

suite('CopySizeEstimator', () => {
    test('nothing loaded uses the fallback width, so a copy right after opening still gets a tier', () => {
        const cache = new ChunkCache(DEFAULT_CONFIG)
        // 10 rows × 2 columns: 2 cells of fallback width + 1 tab per row, 9 line breaks
        const raw = 10 * (2 * FALLBACK_CELL_CHARS + 1) + 9 * 2
        expect(estimateCopyChars(selection([iv(1, 10)], [iv(1, 2)]), cache, 2)).to.equal(Math.ceil(raw * ESTIMATE_MARGIN))
    })

    test('a loaded column uses the mean width of its own loaded cells, because they are the copied text', () => {
        const cache = new ChunkCache(DEFAULT_CONFIG)
        cache.store(page(0, 0, 50, 20, '64.9352'))
        // 100 rows × column 1, of which rows 1-50 are loaded: 7 characters each, no tabs, 99 line breaks
        const raw = 100 * 7 + 99 * 2
        expect(estimateCopyChars(selection([iv(1, 100)], [iv(1, 1)]), cache, 2)).to.equal(Math.ceil(raw * ESTIMATE_MARGIN))
    })

    test('an unloaded column uses the mean of all loaded cells, not the fallback', () => {
        const cache = new ChunkCache(DEFAULT_CONFIG)
        cache.store(page(0, 0, 50, 20, '1234'))
        // Column 500 was never loaded; it is estimated at the 4-character mean of what is loaded
        const raw = 10 * 4 + 9 * 1
        expect(estimateCopyChars(selection([iv(1, 10)], [iv(500, 500)]), cache, 1)).to.equal(Math.ceil(raw * ESTIMATE_MARGIN))
    })

    test('quoted text is measured as it will be written, quotes included', () => {
        const cache = new ChunkCache(DEFAULT_CONFIG)
        cache.store(page(0, 0, 1, 1, 'a\tb'))
        // "a\tb" is written as "\"a\tb\"": 5 characters
        expect(estimateCopyChars(selection([iv(1, 1)], [iv(1, 1)]), cache, 2)).to.equal(Math.ceil(5 * ESTIMATE_MARGIN))
    })

    test('an empty selection estimates zero', () => {
        expect(estimateCopyChars(selection([], [iv(1, 1)]), new ChunkCache(DEFAULT_CONFIG), 2)).to.equal(0)
    })

    test('a very wide selection is estimated without walking every column', () => {
        const cache = new ChunkCache(DEFAULT_CONFIG)
        cache.store(page(0, 0, 1, 20, '1'))
        const wide = { ...selection([iv(1, 1)], [iv(1, 10_000_000)]), numCols: 10_000_000 }
        const raw = 10_000_000 * 1 + (10_000_000 - 1)
        expect(estimateCopyChars(wide, cache, 2)).to.equal(Math.ceil(raw * ESTIMATE_MARGIN))
    })
})

suite('LoadedSelection', () => {
    test('returns the selected cells as a dense rectangle, leaving the gaps out', () => {
        const cache = new ChunkCache(DEFAULT_CONFIG)
        const data = [['a', 'b', 'c'], ['d', 'e', 'f'], ['g', 'h', 'i']]
        cache.store({ data, startRow: 0, startCol: 0 })
        const rows = readLoadedSelection(selection([iv(1, 1), iv(3, 3)], [iv(1, 1), iv(3, 3)]), cache, 64_000)
        expect(rows).to.deep.equal([['a', 'c'], ['g', 'i']])
    })

    test('one missing cell makes the whole selection go to MATLAB, never a mix of sources', () => {
        const cache = new ChunkCache(DEFAULT_CONFIG)
        cache.store(page(0, 0, 50, 20, '1'))
        // Row 51 is in the next chunk, which isn't loaded
        expect(readLoadedSelection(selection([iv(50, 51)], [iv(1, 1)]), cache, 64_000)).to.equal(null)
    })

    test('a selection larger than the cache can hold is rejected before any cell is read', () => {
        const reads: number[] = []
        const counting = {
            get: (row: number) => { reads.push(row); return '1' },
            forEachLoadedChunk: () => {}
        }
        expect(readLoadedSelection(selection([iv(1, 1000)], [iv(1, 1000)]), counting, 64_000)).to.equal(null)
        expect(reads).to.have.length(0)
    })

    test('sampling the cache for an estimate does not change which chunk is evicted next', () => {
        const config = { ...DEFAULT_CONFIG, maxChunks: 2 }
        const cache = new ChunkCache(config)
        cache.store(page(0, 0, 50, 20, 'old'))
        cache.store(page(50, 0, 50, 20, 'new'))
        cache.forEachLoadedChunk(() => {})
        cache.store(page(100, 0, 50, 20, 'newest'))
        // The oldest chunk is still the one evicted, as if the estimate had never run
        expect(cache.get(0, 0)).to.equal(null)
        expect(cache.get(50, 0)).to.equal('new')
    })
})
