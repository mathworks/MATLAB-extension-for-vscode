// Copyright 2026 The MathWorks, Inc.

// Shared by the webview and the extension host bundles: must not import vscode or Node modules.

import { Interval } from '../grid/AxisSelection'
import { VariableKind } from '../grid/SelectionFormatter'

/**
 * What a copy puts on the clipboard. One value per copy command; a new flavor (for example full precision)
 * gets its own command and serializer rather than a mode flag on an existing one.
 */
export type CopyFlavor = 'literal'

/** Whether MATLAB can answer copy slices right now. */
export type MatlabAvailability = 'idle' | 'busy' | 'disconnected'

/** When the progress notification of a sliced copy appears. */
export type CopyProgressMode = 'afterDelay' | 'immediate'

/** Why a copy was refused before anything was fetched. */
export type CopyRefusalReason = 'tooLarge' | 'unavailable'

/**
 * The selection frozen when the user copied: 1-based, inclusive, sorted, non-overlapping intervals per
 * axis, with "all" already resolved against the size at that moment. Copy never reads the live selection
 * model, so it can run in the extension host and isn't affected by later selection changes.
 */
export interface ResolvedCopySelection {
    readonly varName: string
    readonly numRows: number
    readonly numCols: number
    readonly rows: readonly Interval[]
    readonly cols: readonly Interval[]
}

/** What the host needs to word a copy's messages, computed once in the webview. */
export interface CopySummary {
    readonly rows: number
    readonly cols: number
    /** The whole variable is selected, so messages say "entire table" / "entire array". */
    readonly entire: boolean
    readonly kind: VariableKind
    /** The selection in words, e.g. "row 3 column 3 to row 12 column 5", used in copy messages and announcements. */
    readonly description: string
}

/** Turns the cells of a copy into clipboard text. One implementation per flavor. */
export interface CopySerializer {
    /** Appends one band of rows; each row lists the selected cells left to right. */
    appendRows: (rows: ReadonlyArray<readonly string[]>) => void
    /** Characters written so far, so the job can stop before the result passes the hard limit. */
    readonly length: number
    /** Joins the bands once and returns the clipboard text. */
    finish: () => string
}

/**
 * Number of selected positions in sorted, disjoint intervals.
 * @param intervals - 1-based inclusive intervals.
 * @returns The count of positions covered.
 */
export function countPositions (intervals: readonly Interval[]): number {
    let total = 0
    for (const interval of intervals) total += interval.end - interval.start + 1
    return total
}

/**
 * Whether a position lies in sorted, disjoint intervals. Binary search, because an axis may hold up to
 * 10,000 intervals.
 * @param intervals - 1-based inclusive intervals, sorted.
 * @param position - 1-based position.
 * @returns True if the position is covered.
 */
export function intervalsContain (intervals: readonly Interval[], position: number): boolean {
    let low = 0
    let high = intervals.length - 1
    while (low <= high) {
        const mid = (low + high) >> 1
        const interval = intervals[mid]
        if (position < interval.start) {
            high = mid - 1
        } else if (position > interval.end) {
            low = mid + 1
        } else {
            return true
        }
    }
    return false
}
