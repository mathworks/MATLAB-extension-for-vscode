// Copyright 2026 The MathWorks, Inc.

// Unit tests for SelectionAnnouncer: two hidden live regions used in turn, with an optional delay.
// The announcer knows nothing about selections; what to say and when is decided by webview-grid.ts.

import { expect } from 'chai'
import * as sinon from 'sinon'
import { SelectionAnnouncer, SELECTION_ANNOUNCE_DELAY_MS } from '../../variableviewer/grid/SelectionAnnouncer'

function texts (host: HTMLElement): string[] {
    return Array.from(host.querySelectorAll('.vv-announcer')).map(region => region.textContent ?? '')
}

suite('SelectionAnnouncer', () => {
    let clock: sinon.SinonFakeTimers
    let host: HTMLElement

    setup(() => {
        clock = sinon.useFakeTimers()
        host = document.createElement('div')
        document.body.appendChild(host)
    })

    teardown(() => {
        clock.restore()
        host.remove()
    })

    // Screen readers only treat role="status" elements as polite live regions; sr-only keeps them unseen
    test('creates two hidden status regions in the host', () => {
        // Exercise
        const announcer = new SelectionAnnouncer(host)
        const regions = Array.from(host.querySelectorAll('.vv-announcer'))

        // Verify
        expect(regions.length).to.equal(2)
        expect(regions.every(r => r.getAttribute('role') === 'status' && r.classList.contains('sr-only'))).to.equal(true)
        announcer.dispose()
    })

    // A live region doesn't re-read identical text, so the same message twice must land in the other region
    test('messages alternate between the regions, so the same text twice is announced twice', () => {
        // Setup
        const announcer = new SelectionAnnouncer(host)

        // Exercise
        announcer.announceNow('Copied to clipboard')
        const first = texts(host)
        announcer.announceNow('Copied to clipboard')
        const second = texts(host)

        // Verify
        expect(first).to.deep.equal(['Copied to clipboard', ''])
        expect(second).to.deep.equal(['', 'Copied to clipboard'])
        announcer.dispose()
    })

    // A held key must give one announcement, of the final selection
    test('announceAfterDelay writes only after the delay, and a later call replaces the pending text', () => {
        // Setup
        const announcer = new SelectionAnnouncer(host)

        // Exercise
        announcer.announceAfterDelay('first')
        clock.tick(SELECTION_ANNOUNCE_DELAY_MS - 1)
        const beforeDelay = texts(host)
        announcer.announceAfterDelay('second')
        clock.tick(SELECTION_ANNOUNCE_DELAY_MS)

        // Verify
        expect(beforeDelay).to.deep.equal(['', ''])
        expect(texts(host)).to.deep.equal(['second', ''])
        announcer.dispose()
    })

    // A stale selection summary must never be read after a copy message
    test('announceNow cancels a pending delayed announcement', () => {
        // Setup
        const announcer = new SelectionAnnouncer(host)
        announcer.announceAfterDelay('x range row 1 column 1 to row 2 column 2, 4 cells total')

        // Exercise
        announcer.announceNow('Nothing to copy')
        clock.tick(SELECTION_ANNOUNCE_DELAY_MS * 2)

        // Verify
        expect(texts(host)).to.deep.equal(['Nothing to copy', ''])
        announcer.dispose()
    })

    test('dispose clears the pending timer and removes the regions', () => {
        // Setup
        const announcer = new SelectionAnnouncer(host)
        announcer.announceAfterDelay('pending')

        // Exercise
        announcer.dispose()
        clock.tick(SELECTION_ANNOUNCE_DELAY_MS * 2)

        // Verify
        expect(host.querySelectorAll('.vv-announcer').length).to.equal(0)
        expect(clock.countTimers()).to.equal(0)
    })
})
