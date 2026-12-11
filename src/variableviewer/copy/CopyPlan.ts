// Copyright 2026 The MathWorks, Inc.

// Shared by the webview and the extension host bundles: must not import vscode or Node modules.

import { Interval } from '../grid/AxisSelection'
import { ResolvedCopySelection, countPositions } from './CopyTypes'

/** Cells per MATLAB slice: about 250 ms of MATLAB work, so a cancel takes effect quickly. */
export const BLOCK_CELLS = 50_000

/**
 * Characters per MATLAB slice. About 1/18 of the ~9 million characters at which MATLAB starts to hang, so
 * even a 10× underestimate stays below it.
 */
export const BLOCK_CHARS = 500_000

/** A slice this many times over BLOCK_CHARS means the estimate was too low, so the next bands are halved. */
export const OVERSIZE_FACTOR = 2

/** A contiguous range fetched from MATLAB, with the selected positions inside it. */
export interface FetchRun {
    readonly start: number
    readonly end: number
    readonly selected: readonly Interval[]
}

/** One MATLAB slice request, 1-based. */
export interface CopyBlock {
    readonly startRow: number
    readonly startCol: number
    readonly numRows: number
    readonly numCols: number
}

/** A band of rows: one slice per column piece, assembled into rows once every slice has arrived. */
export interface CopyBand {
    readonly rows: FetchRun
    readonly blocks: readonly CopyBlock[]
    readonly selectedRows: number
}

/**
 * Merges consecutive selected intervals into fetched runs while the unselected positions inside a run are
 * no more than the selected ones. At most half of a fetched run is thrown away, and a stepped selection
 * such as 1:2:20000 becomes one run instead of 10,000 requests.
 * @param intervals - Sorted, disjoint, 1-based intervals.
 * @returns The runs to fetch, in order.
 */
export function mergeRuns (intervals: readonly Interval[]): FetchRun[] {
    const runs: FetchRun[] = []
    let current: { start: number, end: number, selected: Interval[], selectedCount: number } | null = null
    for (const interval of intervals) {
        const length = interval.end - interval.start + 1
        if (current != null) {
            const hull = interval.end - current.start + 1
            const selectedCount = current.selectedCount + length
            if (hull - selectedCount <= selectedCount) {
                current.end = interval.end
                current.selected.push(interval)
                current.selectedCount = selectedCount
                continue
            }
            runs.push({ start: current.start, end: current.end, selected: current.selected })
        }
        current = { start: interval.start, end: interval.end, selected: [interval], selectedCount: length }
    }
    if (current != null) runs.push({ start: current.start, end: current.end, selected: current.selected })
    return runs
}

/**
 * The parts of sorted intervals that fall within [start, end].
 * @param intervals - Sorted, disjoint intervals.
 * @param start - First position kept.
 * @param end - Last position kept.
 * @returns The clipped intervals.
 */
export function clipIntervals (intervals: readonly Interval[], start: number, end: number): Interval[] {
    const out: Interval[] = []
    for (const interval of intervals) {
        if (interval.end < start || interval.start > end) continue
        out.push({ start: Math.max(start, interval.start), end: Math.min(end, interval.end) })
    }
    return out
}

/** Splits a run into pieces of at most maxLength positions, dropping pieces with nothing selected. */
function splitRun (run: FetchRun, maxLength: number): FetchRun[] {
    const pieces: FetchRun[] = []
    for (let start = run.start; start <= run.end; start += maxLength) {
        const end = Math.min(run.end, start + maxLength - 1)
        const selected = clipIntervals(run.selected, start, end)
        if (selected.length > 0) pieces.push({ start, end, selected })
    }
    return pieces
}

/** The smallest selected position at or after a position, or null if there is none. */
function firstSelectedFrom (intervals: readonly Interval[], position: number): number | null {
    for (const interval of intervals) {
        if (interval.end >= position) return Math.max(position, interval.start)
    }
    return null
}

/**
 * Plans the MATLAB slices for one copy, a band at a time, so a band's height can still shrink when a slice
 * turns out larger than estimated.
 */
export class CopyPlanner {
    /** Selected rows in the whole copy, for progress. */
    readonly totalSelectedRows: number

    private readonly rowRuns: readonly FetchRun[]
    private readonly colPieces: readonly FetchRun[]
    private bandRows: number
    private runIndex: number = 0
    private nextRow: number

    /**
     * @param selection - The frozen selection.
     * @param charsPerCell - Estimated characters per cell, separator included.
     */
    constructor (selection: ResolvedCopySelection, charsPerCell: number) {
        const cellChars = Math.max(1, charsPerCell)
        this.totalSelectedRows = countPositions(selection.rows)
        this.rowRuns = mergeRuns(selection.rows)

        // A row wider than the budget is split by columns too, so even a 1 × 2,000,000 copy stays in budget
        const maxPieceCols = Math.max(1, Math.floor(Math.min(BLOCK_CELLS, BLOCK_CHARS / cellChars)))
        const pieces: FetchRun[] = []
        for (const run of mergeRuns(selection.cols)) {
            for (const piece of splitRun(run, maxPieceCols)) pieces.push(piece)
        }
        this.colPieces = pieces

        const widest = this.colPieces.reduce((max, piece) => Math.max(max, piece.end - piece.start + 1), 1)
        this.bandRows = Math.max(1, Math.min(
            Math.floor(BLOCK_CELLS / widest),
            Math.floor(BLOCK_CHARS / (widest * cellChars))
        ))
        this.nextRow = this.rowRuns.length > 0 ? this.rowRuns[0].start : 1
    }

    /** Rows per band at the moment; halved by shrinkBands. */
    get currentBandRows (): number {
        return this.bandRows
    }

    /**
     * The next band to fetch, or null when every selected row has been planned.
     * @returns The band and its slices.
     */
    nextBand (): CopyBand | null {
        while (this.runIndex < this.rowRuns.length) {
            const run = this.rowRuns[this.runIndex]
            // Start at a selected row, so a band never begins inside a gap
            const start = firstSelectedFrom(run.selected, this.nextRow)
            if (start == null) {
                this.advanceRun()
                continue
            }
            const end = Math.min(run.end, start + this.bandRows - 1)
            const selected = clipIntervals(run.selected, start, end)
            if (end >= run.end) {
                this.advanceRun()
            } else {
                this.nextRow = end + 1
            }
            const blocks = this.colPieces.map(piece => ({
                startRow: start,
                startCol: piece.start,
                numRows: end - start + 1,
                numCols: piece.end - piece.start + 1
            }))
            return { rows: { start, end, selected }, blocks, selectedRows: countPositions(selected) }
        }
        return null
    }

    /** Halves the band height for the bands still to come, after a slice came back larger than estimated. */
    shrinkBands (): void {
        this.bandRows = Math.max(1, Math.floor(this.bandRows / 2))
    }

    /** Column pieces, in order; slice i of a band covers piece i. */
    get columnPieces (): readonly FetchRun[] {
        return this.colPieces
    }

    private advanceRun (): void {
        this.runIndex += 1
        if (this.runIndex < this.rowRuns.length) this.nextRow = this.rowRuns[this.runIndex].start
    }
}

/**
 * Keeps only the selected rows and columns of a band's slices, in order.
 * @param band - The band the slices belong to.
 * @param pieces - The column pieces; slice i covers piece i.
 * @param slices - The cells MATLAB returned, one array per slice.
 * @returns The selected rows, each listing the selected cells left to right.
 * @throws If a slice is missing cells, for example because the variable shrank during the copy.
 */
export function assembleBand (band: CopyBand, pieces: readonly FetchRun[], slices: ReadonlyArray<ReadonlyArray<readonly string[]>>): string[][] {
    if (slices.length !== pieces.length) throw new Error('Copy slice is missing')
    const out: string[][] = []
    for (const rowRange of band.rows.selected) {
        for (let row = rowRange.start; row <= rowRange.end; row++) {
            const localRow = row - band.rows.start
            const line: string[] = []
            for (let p = 0; p < pieces.length; p++) {
                const sliceRow = slices[p][localRow]
                if (sliceRow == null) throw new Error('Copy slice is missing rows')
                for (const colRange of pieces[p].selected) {
                    for (let col = colRange.start; col <= colRange.end; col++) {
                        const text = sliceRow[col - pieces[p].start]
                        if (text == null) throw new Error('Copy slice is missing columns')
                        line.push(text)
                    }
                }
            }
            out.push(line)
        }
    }
    return out
}
