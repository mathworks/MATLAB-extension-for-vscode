// Copyright 2026 The MathWorks, Inc.

import { AxisSelectionState } from '../types'

/** A run of selected positions, 1-based and inclusive. */
export interface Interval {
    readonly start: number
    readonly end: number
}

/** One axis of a typed index expression (select by index): `:` or an explicit list of positions. */
export type AxisSpec =
    | { readonly kind: 'all' }
    | { readonly kind: 'intervals', readonly intervals: readonly Interval[] }

/** Read-only view of one selection axis, given to the formatter, the snapshot and tests. */
export interface ReadonlyAxisSelection {
    contains: (index: number) => boolean
    isAll: () => boolean
    isEmpty: () => boolean
    count: () => number
    getIntervals: () => readonly Interval[]
    nearestSelected: (position: number) => number | null
    getAnchor: () => number | null
    getLead: () => number | null
}

/**
 * The selected positions of one axis (rows or columns), plus its anchor and lead.
 *
 * Positions are stored as sorted, non-overlapping, non-touching intervals. "All" is a flag rather
 * than a range so that a whole-row or whole-column selection keeps covering the axis when the
 * variable grows. Any operation that changes which positions are selected clears the flag.
 *
 * This class holds no rule that involves the other axis; GridSelectionModel is its only writer.
 */
export class AxisSelection implements ReadonlyAxisSelection {
    private length: number = 0
    private all: boolean = false
    private intervals: Interval[] = []
    private anchor: number | null = null
    private lead: number | null = null

    /**
     * Sets the number of positions on the axis. Ranges are clipped and "all" is kept.
     * An anchor or lead beyond the new length is clamped to it; GridSelectionModel then moves it to
     * the nearest selected position if needed. Clamping first loses nothing, because every remaining
     * position is at or below the new length.
     * @param length - The new number of positions; 0 resets the axis.
     */
    setLength (length: number): void {
        this.length = length
        if (length <= 0) {
            this.reset()
            return
        }
        this.removePositions(length + 1, Number.MAX_SAFE_INTEGER)
        this.anchor = this.clampOrNull(this.anchor)
        this.lead = this.clampOrNull(this.lead)
    }

    /**
     * Selects only the given position and makes it both the anchor and the lead (plain click or arrow).
     * @param index - 1-based position.
     */
    selectOnly (index: number): void {
        this.all = false
        this.intervals = []
        this.addPositions(index, index)
        this.anchor = this.clampOrNull(index)
        this.lead = this.anchor
    }

    /**
     * Replaces the selection with the span between two positions, in either order (Shift).
     * The anchor and lead are not changed.
     * @param from - 1-based position at one end.
     * @param to - 1-based position at the other end.
     */
    selectSpan (from: number, to: number): void {
        this.all = false
        this.intervals = []
        this.addPositions(from, to)
    }

    /**
     * Adds the range between two positions, in either order. On an "all" axis every position stays
     * selected, now as an explicit range. The anchor and lead are not changed.
     * @param from - 1-based position at one end.
     * @param to - 1-based position at the other end.
     */
    addRange (from: number, to: number): void {
        this.materializeAll()
        this.addPositions(from, to)
    }

    /**
     * Removes the range between two positions, in either order. The anchor and lead are not changed.
     * @param from - 1-based position at one end.
     * @param to - 1-based position at the other end.
     */
    removeRange (from: number, to: number): void {
        this.materializeAll()
        this.removePositions(Math.min(from, to), Math.max(from, to))
    }

    /** Selects every position, now and after the axis grows. The anchor and lead are not changed. */
    selectAll (): void {
        this.all = true
        this.intervals = []
    }

    /** Deselects every position but keeps the anchor and lead (the empty-axis rule). */
    clearPositions (): void {
        this.all = false
        this.intervals = []
    }

    /** Deselects every position and removes the anchor and lead (a 0-length axis). */
    reset (): void {
        this.all = false
        this.intervals = []
        this.anchor = null
        this.lead = null
    }

    /**
     * Sets the anchor and lead without changing which positions are selected, so "all" is kept.
     * @param anchor - 1-based anchor position.
     * @param lead - 1-based lead position.
     */
    setAnchorAndLead (anchor: number, lead: number): void {
        this.anchor = this.clampOrNull(anchor)
        this.lead = this.clampOrNull(lead)
    }

    /**
     * Captures the axis so a gesture can restore its base on every move, or so it can be saved.
     * @returns A copy that later changes to the axis don't affect.
     */
    toState (): AxisSelectionState {
        return {
            all: this.all,
            intervals: this.intervals.map(interval => ({ start: interval.start, end: interval.end })),
            anchor: this.anchor,
            lead: this.lead
        }
    }

    /**
     * Restores a captured state. Intervals go through the normal add path, so a saved state that is
     * unsorted, overlapping or longer than the axis still yields a valid selection.
     * @param state - A state from toState, possibly saved before the axis changed length.
     */
    applyState (state: AxisSelectionState): void {
        this.all = false
        this.intervals = []
        for (const interval of state.intervals) {
            this.addPositions(interval.start, interval.end)
        }
        if (state.all) {
            this.selectAll()
        }
        this.anchor = this.clampOrNull(state.anchor)
        this.lead = this.clampOrNull(state.lead)
    }

    contains (index: number): boolean {
        if (this.all) {
            return index >= 1 && index <= this.length
        }
        const i = this.firstIndexEndingAtOrAfter(index)
        return i < this.intervals.length && this.intervals[i].start <= index
    }

    isAll (): boolean {
        return this.all
    }

    isEmpty (): boolean {
        return this.all ? this.length === 0 : this.intervals.length === 0
    }

    count (): number {
        if (this.all) {
            return this.length
        }
        let total = 0
        for (const interval of this.intervals) {
            total += interval.end - interval.start + 1
        }
        return total
    }

    /**
     * Returns the selected intervals; an "all" axis reports one interval covering its current length.
     * @returns Sorted, non-overlapping intervals.
     */
    getIntervals (): readonly Interval[] {
        if (this.all) {
            return this.length > 0 ? [{ start: 1, end: this.length }] : []
        }
        return this.intervals
    }

    /**
     * The selected position closest to the given one, ties going to the lower position.
     * @param position - 1-based position.
     * @returns The nearest selected position, or null if nothing is selected.
     */
    nearestSelected (position: number): number | null {
        if (this.all) return this.length > 0 ? Math.min(this.length, Math.max(1, position)) : null
        if (this.intervals.length === 0) return null
        const i = this.firstIndexEndingAtOrAfter(position)
        if (i < this.intervals.length && this.intervals[i].start <= position) return position
        const after = i < this.intervals.length ? this.intervals[i].start : null
        const before = i > 0 ? this.intervals[i - 1].end : null
        if (before == null) return after
        if (after == null) return before
        return position - before <= after - position ? before : after
    }

    getAnchor (): number | null {
        return this.anchor
    }

    getLead (): number | null {
        return this.lead
    }

    // ── Range helpers ──────────────────────────────────────────────

    /** Turns an "all" flag into the explicit range it currently covers, before positions are edited. */
    private materializeAll (): void {
        if (!this.all) return
        this.all = false
        this.intervals = this.length > 0 ? [{ start: 1, end: this.length }] : []
    }

    /**
     * Inserts a range, merging every interval it overlaps or touches. Positions outside 1..length are
     * dropped, because a caller may still hold a position from before a resize.
     */
    private addPositions (from: number, to: number): void {
        const start = Math.max(1, Math.min(from, to))
        const end = Math.min(this.length, Math.max(from, to))
        if (start > end) return

        // Touching intervals merge too, hence the -1 / +1
        const first = this.firstIndexEndingAtOrAfter(start - 1)
        const last = this.lastIndexStartingAtOrBefore(end + 1)
        if (first > last) {
            this.intervals.splice(first, 0, { start, end })
            return
        }
        const merged: Interval = {
            start: Math.min(start, this.intervals[first].start),
            end: Math.max(end, this.intervals[last].end)
        }
        this.intervals.splice(first, last - first + 1, merged)
    }

    /** Removes a range (start <= end), splitting or trimming the intervals it overlaps. */
    private removePositions (start: number, end: number): void {
        const first = this.firstIndexEndingAtOrAfter(start)
        const last = this.lastIndexStartingAtOrBefore(end)
        if (first > last) return

        const remaining: Interval[] = []
        if (this.intervals[first].start < start) {
            remaining.push({ start: this.intervals[first].start, end: start - 1 })
        }
        if (this.intervals[last].end > end) {
            remaining.push({ start: end + 1, end: this.intervals[last].end })
        }
        this.intervals.splice(first, last - first + 1, ...remaining)
    }

    /** Binary search: index of the first interval whose end is at or after the position, or the count if none. */
    private firstIndexEndingAtOrAfter (position: number): number {
        let lo = 0
        let hi = this.intervals.length
        while (lo < hi) {
            const mid = (lo + hi) >>> 1
            if (this.intervals[mid].end < position) {
                lo = mid + 1
            } else {
                hi = mid
            }
        }
        return lo
    }

    /** Binary search: index of the last interval whose start is at or before the position, or -1 if none. */
    private lastIndexStartingAtOrBefore (position: number): number {
        let lo = 0
        let hi = this.intervals.length
        while (lo < hi) {
            const mid = (lo + hi) >>> 1
            if (this.intervals[mid].start <= position) {
                lo = mid + 1
            } else {
                hi = mid
            }
        }
        return lo - 1
    }

    /** Clamps a position to 1..length, or returns null when there is no position or the axis is empty. */
    private clampOrNull (position: number | null): number | null {
        if (position == null || this.length <= 0) return null
        return Math.min(this.length, Math.max(1, position))
    }
}
