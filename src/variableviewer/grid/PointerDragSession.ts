// Copyright 2026 The MathWorks, Inc.

/** Callbacks of one drag. onEnd runs exactly once, however the drag ends. */
export interface PointerDragHandlers {
    readonly onMove: (clientX: number, clientY: number) => void
    readonly onEnd: () => void
}

/** MouseEvent.buttons value when only the primary button is held. */
const PRIMARY_ONLY = 1

/**
 * The lifetime of one pointer drag, shared by selection drags and column resize.
 *
 * With pointer capture every later move and release comes to the target, even when the pointer is
 * outside the webview, so a release outside the window can no longer leave a drag running with no
 * button held. The drag ends exactly once, on whichever comes first: pointerup, pointercancel,
 * lostpointercapture, a move whose buttons are anything but the primary button alone, or end().
 * Its listeners live on the target only and are removed when it ends.
 */
export class PointerDragSession {
    private ended: boolean = false

    /**
     * Starts the drag and captures the pointer.
     * @param target - An element that is never replaced during the drag (gridOuter); capture on an
     * element that is destroyed would silently end the drag.
     * @param pointerId - PointerEvent.pointerId of the press.
     * @param handlers - Move and end callbacks.
     */
    constructor (
        private readonly target: HTMLElement,
        private readonly pointerId: number,
        private readonly handlers: PointerDragHandlers
    ) {
        target.addEventListener('pointermove', this.handleMove)
        target.addEventListener('pointerup', this.handlePointerEnd)
        target.addEventListener('pointercancel', this.handlePointerEnd)
        target.addEventListener('lostpointercapture', this.handlePointerEnd)
        try {
            target.setPointerCapture(pointerId)
        } catch {
            // The pointer is no longer active (it was released before the session started). The
            // listeners still end the drag on the next pointer event that reaches the target.
        }
    }

    /** Ends the drag early (grid rebuilt, renderer disposed). Calls onEnd if the drag hadn't ended yet. */
    end (): void {
        this.finish()
    }

    private readonly handleMove = (e: PointerEvent): void => {
        if (e.pointerId !== this.pointerId) return
        // buttons === 0 means the release was lost; any other value means another button was pressed
        // during the drag; either ends the drag. A second button fires no pointerdown, and pointerup waits for every
        // button, so this is the only place either can be seen
        if (e.buttons !== PRIMARY_ONLY) {
            this.finish()
            return
        }
        this.handlers.onMove(e.clientX, e.clientY)
    }

    private readonly handlePointerEnd = (e: PointerEvent): void => {
        if (e.pointerId !== this.pointerId) return
        this.finish()
    }

    private finish (): void {
        if (this.ended) return
        this.ended = true
        // Listeners first, so the lostpointercapture fired by the release below doesn't re-enter
        this.target.removeEventListener('pointermove', this.handleMove)
        this.target.removeEventListener('pointerup', this.handlePointerEnd)
        this.target.removeEventListener('pointercancel', this.handlePointerEnd)
        this.target.removeEventListener('lostpointercapture', this.handlePointerEnd)
        if (this.target.hasPointerCapture(this.pointerId)) {
            this.target.releasePointerCapture(this.pointerId)
        }
        this.handlers.onEnd()
    }
}
