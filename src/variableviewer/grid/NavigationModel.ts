// Copyright 2026 The MathWorks, Inc.

import { MatlabCellCoord } from '../types'

/** Computes the target cell for keyboard navigation within grid bounds. */
export class NavigationModel {
    private pageSize: number = 20

    setPageSize (size: number): void {
        this.pageSize = size
    }

    /**
     * Computes the new cell coordinate after a key press, clamped to grid boundaries.
     * @param key - The keyboard event key string (e.g. 'ArrowDown', 'Home', 'PageDown').
     * @param currentCell - The current active cell coordinate (1-based).
     * @param gridDimensions - Tuple of [totalRows, totalCols] defining the grid bounds.
     * @param ctrlKey - Whether Ctrl (or Cmd on macOS) is held.
     * @returns The new cell coordinate; the current cell when a navigation key can't move (at the edge of
     * the grid), so callers can still block the browser default; or null if the key isn't a navigation key.
     */
    computeMove (key: string, currentCell: MatlabCellCoord, gridDimensions: [number, number], ctrlKey: boolean): MatlabCellCoord | null {
        const [numRows, numCols] = gridDimensions
        let { row, col } = currentCell

        switch (key) {
            case 'ArrowDown':
                if (ctrlKey) { row = numRows } else if (row < numRows) { row++ }
                break
            case 'ArrowUp':
                if (ctrlKey) { row = 1 } else if (row > 1) { row-- }
                break
            case 'ArrowRight':
                if (ctrlKey) { col = numCols } else if (col < numCols) { col++ }
                break
            case 'ArrowLeft':
                if (ctrlKey) { col = 1 } else if (col > 1) { col-- }
                break
            case 'Home':
                if (ctrlKey) { row = 1; col = 1 } else { col = 1 }
                break
            case 'End':
                if (ctrlKey) { row = numRows; col = numCols } else { col = numCols }
                break
            case 'PageDown':
                row = Math.min(numRows, row + this.pageSize)
                break
            case 'PageUp':
                row = Math.max(1, row - this.pageSize)
                break
            default:
                return null
        }

        return { row, col }
    }
}
