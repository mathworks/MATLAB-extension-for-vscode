// Copyright 2026 The MathWorks, Inc.

// Shared by the webview and the extension host bundles: must not import vscode or Node modules.

import { ResolvedCopySelection, countPositions, intervalsContain } from './CopyTypes'
import { LoadedText } from './LoadedSelection'
import { tsvField } from './TsvSerializer'

/**
 * Covers columns whose loaded part isn't representative, for example a table text column whose long
 * values are further down.
 */
export const ESTIMATE_MARGIN = 1.25

/** Width per cell when nothing is loaded yet (a race right after opening): a wide display double plus margin. */
export const FALLBACK_CELL_CHARS = 12

interface WidthSample {
    chars: number
    cells: number
}

/**
 * Estimated clipboard length of a selection that isn't fully loaded. The loaded cells are
 * the same strings the copy will produce, so they are an exact sample of its text rather than a
 * worst-case guess per type.
 * - A selected column with loaded cells uses the mean width of those cells.
 * - Any other selected column uses the mean width of all loaded cells.
 * @param selection - The frozen selection.
 * @param loaded - The grid's loaded text.
 * @param eolLength - Length of the line ending between rows.
 * @returns The estimated number of characters, margin included, rounded up.
 */
export function estimateCopyChars (selection: ResolvedCopySelection, loaded: LoadedText, eolLength: number): number {
    const numRows = countPositions(selection.rows)
    const numCols = countPositions(selection.cols)
    if (numRows === 0 || numCols === 0) return 0

    const perColumn = new Map<number, WidthSample>()
    const overall: WidthSample = { chars: 0, cells: 0 }
    loaded.forEachLoadedChunk((data, startRow, startCol) => {
        for (const row of data) {
            for (let i = 0; i < row.length; i++) {
                const width = tsvField(row[i]).length
                const col = startCol + i + 1
                const sample = perColumn.get(col) ?? { chars: 0, cells: 0 }
                sample.chars += width
                sample.cells += 1
                perColumn.set(col, sample)
                overall.chars += width
                overall.cells += 1
            }
        }
    })

    const fallbackWidth = overall.cells > 0 ? overall.chars / overall.cells : FALLBACK_CELL_CHARS
    // Walk the sampled columns rather than the selected ones: a 1 × 1,000,000 selection must not loop a
    // million times, while at most 64 chunks' worth of columns are ever sampled
    let sampledWidth = 0
    let sampledCols = 0
    for (const [col, sample] of perColumn) {
        if (!intervalsContain(selection.cols, col)) continue
        sampledWidth += sample.chars / sample.cells
        sampledCols += 1
    }
    const rowWidth = sampledWidth + (numCols - sampledCols) * fallbackWidth + (numCols - 1)
    const total = numRows * rowWidth + (numRows - 1) * eolLength
    return Math.ceil(total * ESTIMATE_MARGIN)
}
