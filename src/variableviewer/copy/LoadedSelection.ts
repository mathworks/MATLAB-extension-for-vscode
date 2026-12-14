// Copyright 2026 The MathWorks, Inc.

// Shared by the webview and the extension host bundles: must not import vscode or Node modules.

import { ResolvedCopySelection, countPositions } from './CopyTypes'

/** Read access to the text the grid has loaded. Indices are 0-based, as in ChunkCache. */
export interface LoadedText {
    /** The cell's string, or null if it isn't loaded. */
    get: (row: number, col: number) => string | null
    /** Visits every loaded chunk with its cells and 0-based origin. */
    forEachLoadedChunk: (visit: (data: ReadonlyArray<readonly string[]>, startRow: number, startCol: number) => void) => void
}

/**
 * The selected cells, if every one of them is loaded; otherwise null. Gaps are left out, so the result is
 * always a dense rectangle in row and column order.
 * @param selection - The frozen selection.
 * @param loaded - The grid's loaded text.
 * @param maxCells - Selections larger than this are rejected before any cell is read; the cache can't
 *   hold more than its capacity, so such a selection can't be fully loaded.
 * @returns The rows of selected cells, or null if the selection isn't fully loaded.
 */
export function readLoadedSelection (selection: ResolvedCopySelection, loaded: LoadedText, maxCells: number): string[][] | null {
    const numRows = countPositions(selection.rows)
    const numCols = countPositions(selection.cols)
    if (numRows * numCols > maxCells) return null

    const out: string[][] = []
    for (const rowRange of selection.rows) {
        for (let row = rowRange.start; row <= rowRange.end; row++) {
            const line: string[] = []
            for (const colRange of selection.cols) {
                for (let col = colRange.start; col <= colRange.end; col++) {
                    const text = loaded.get(row - 1, col - 1)
                    // Stop at the first missing cell: a partly loaded copy must go to MATLAB as a whole
                    if (text == null) return null
                    line.push(text)
                }
            }
            out.push(line)
        }
    }
    return out
}
