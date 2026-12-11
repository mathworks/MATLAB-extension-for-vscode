// Copyright 2026 The MathWorks, Inc.

/**
 * How long a selection announcement waits for further keys. A single press still sounds immediate,
 * and a held Shift+Arrow gives one announcement instead of one per repeat.
 */
export const SELECTION_ANNOUNCE_DELAY_MS = 150

/**
 * Hidden live regions for screen reader announcements (WCAG 4.1.3). It knows nothing about selections:
 * webview-grid.ts decides what to say and when.
 *
 * Two regions are used in turn: a live region doesn't re-read text identical to what it already holds,
 * so with one region a repeated message (Ctrl+C pressed twice) would be silent. Each announcement clears
 * the region used last and writes into the other.
 */
export class SelectionAnnouncer {
    private readonly regions: readonly [HTMLElement, HTMLElement]
    private next: 0 | 1 = 0
    private pendingTimer: ReturnType<typeof setTimeout> | null = null

    /**
     * @param host - Element the two hidden regions are appended to.
     */
    constructor (host: HTMLElement) {
        this.regions = [this.createRegion(host), this.createRegion(host)]
    }

    /**
     * Announces now, cancelling any pending announcement so a stale selection summary is never read
     * after a newer message.
     * @param text - What to say.
     */
    announceNow (text: string): void {
        this.cancelPending()
        this.write(text)
    }

    /**
     * Announces after SELECTION_ANNOUNCE_DELAY_MS, replacing any announcement still pending.
     * @param text - What to say.
     */
    announceAfterDelay (text: string): void {
        this.cancelPending()
        this.pendingTimer = setTimeout(() => {
            this.pendingTimer = null
            this.write(text)
        }, SELECTION_ANNOUNCE_DELAY_MS)
    }

    /** Clears the timer and removes the regions. */
    dispose (): void {
        this.cancelPending()
        for (const region of this.regions) region.remove()
    }

    private write (text: string): void {
        const current = this.regions[this.next]
        const previous = this.regions[this.next === 0 ? 1 : 0]
        previous.textContent = ''
        current.textContent = text
        this.next = this.next === 0 ? 1 : 0
    }

    private cancelPending (): void {
        if (this.pendingTimer != null) {
            clearTimeout(this.pendingTimer)
            this.pendingTimer = null
        }
    }

    private createRegion (host: HTMLElement): HTMLElement {
        const region = document.createElement('div')
        region.className = 'sr-only vv-announcer'
        region.setAttribute('role', 'status')
        host.appendChild(region)
        return region
    }
}
