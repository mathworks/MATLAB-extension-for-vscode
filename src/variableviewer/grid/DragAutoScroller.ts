// Copyright 2026 The MathWorks, Inc.

/**
 * Which axes a drag covers, and so which way it may scroll: a cell drag scrolls both ways, a row-header
 * drag only up and down, a column-header drag only sideways. Without this a column-header drag, which
 * starts above the scroll area, would scroll the grid up.
 */
export type DragAxes = 'both' | 'rows' | 'cols'

/** Distance from an edge of the scroll area, in pixels, within which a drag starts scrolling. */
export const AUTO_SCROLL_EDGE_PX = 24
/** Fastest scroll, in pixels per frame. */
export const AUTO_SCROLL_MAX_SPEED_PX = 40
/** Scroll speed per pixel of depth into the edge zone or past the edge. */
const SPEED_PER_PX = 0.5

/**
 * Scrolls the grid while a selection drag is near or past an edge, and keeps extending the selection
 * each frame so it grows even when the mouse is held still past the edge.
 * It only runs during a real drag: the caller starts it once the press has passed the drag threshold.
 */
export class DragAutoScroller {
    private axes: DragAxes | null = null
    private lastX: number = 0
    private lastY: number = 0
    private frameId: number | null = null

    /**
     * @param scrollContainer - The scrolling element (gridWrap).
     * @param onFrame - Re-runs hit-testing at the given client position and extends the selection.
     */
    constructor (
        private readonly scrollContainer: HTMLElement,
        private readonly onFrame: (clientX: number, clientY: number) => void
    ) {}

    /**
     * Starts tracking a drag; scrolling begins as soon as the pointer is in an edge zone of a covered axis.
     * @param axes - The axes the drag covers.
     * @param clientX - Pointer x in client coordinates.
     * @param clientY - Pointer y in client coordinates.
     */
    start (axes: DragAxes, clientX: number, clientY: number): void {
        this.axes = axes
        this.updatePointer(clientX, clientY)
    }

    /**
     * Records the latest pointer position and starts the frame loop if it is now in an edge zone.
     * @param clientX - Pointer x in client coordinates.
     * @param clientY - Pointer y in client coordinates.
     */
    updatePointer (clientX: number, clientY: number): void {
        this.lastX = clientX
        this.lastY = clientY
        if (this.axes == null || this.frameId != null) return
        const [dx, dy] = this.speeds()
        if (dx !== 0 || dy !== 0) {
            this.frameId = requestAnimationFrame(this.tick)
        }
    }

    /**
     * Re-runs hit-testing at the last pointer position. Called when the grid scrolls for another reason
     * during a drag (mouse wheel), so the selection doesn't lag behind the content until the pointer moves.
     */
    refreshFromLastPointer (): void {
        if (this.axes == null) return
        this.onFrame(this.lastX, this.lastY)
    }

    isTracking (): boolean {
        return this.axes != null
    }

    /** Stops scrolling and tracking; called when the drag ends. */
    stop (): void {
        this.axes = null
        if (this.frameId != null) {
            cancelAnimationFrame(this.frameId)
            this.frameId = null
        }
    }

    dispose (): void {
        this.stop()
    }

    private readonly tick = (): void => {
        this.frameId = null
        if (this.axes == null) return
        const [dx, dy] = this.speeds()
        if (dx === 0 && dy === 0) return
        // The browser clamps scroll offsets, so the selection stops at the first or last row and column
        if (dy !== 0) this.scrollContainer.scrollTop += dy
        if (dx !== 0) this.scrollContainer.scrollLeft += dx
        this.onFrame(this.lastX, this.lastY)
        this.frameId = requestAnimationFrame(this.tick)
    }

    /** Scroll step for each axis this frame: 0 away from the edges, faster the deeper past them. */
    private speeds (): [number, number] {
        const rect = this.scrollContainer.getBoundingClientRect()
        // clientWidth/Height exclude the scrollbars, so the edge zone sits next to the visible content
        const left = rect.left
        const top = rect.top
        const right = rect.left + this.scrollContainer.clientWidth
        const bottom = rect.top + this.scrollContainer.clientHeight
        const dx = this.axes === 'rows' ? 0 : axisSpeed(this.lastX, left, right)
        const dy = this.axes === 'cols' ? 0 : axisSpeed(this.lastY, top, bottom)
        return [dx, dy]
    }
}

/** Negative toward the start edge, positive toward the end edge, 0 in between. */
function axisSpeed (position: number, start: number, end: number): number {
    const intoStart = start + AUTO_SCROLL_EDGE_PX - position
    if (intoStart > 0) return -Math.min(AUTO_SCROLL_MAX_SPEED_PX, Math.ceil(intoStart * SPEED_PER_PX))
    const intoEnd = position - (end - AUTO_SCROLL_EDGE_PX)
    if (intoEnd > 0) return Math.min(AUTO_SCROLL_MAX_SPEED_PX, Math.ceil(intoEnd * SPEED_PER_PX))
    return 0
}
