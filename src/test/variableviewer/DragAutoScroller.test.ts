// Copyright 2026 The MathWorks, Inc.

// Unit tests for DragAutoScroller: it scrolls only near or past an edge, only along the axes the drag
// covers, keeps extending the selection each frame, and stops cleanly. The scroll area is a stub
// at the client origin, 200 px wide and 100 px tall; frames are 16 ms of fake time.

import { expect } from 'chai'
import * as sinon from 'sinon'
import { DragAutoScroller, AUTO_SCROLL_MAX_SPEED_PX } from '../../variableviewer/grid/DragAutoScroller'

const FRAME_MS = 16

function scrollArea (scrollTop: number, scrollLeft: number): HTMLElement {
    const el = document.createElement('div')
    Object.defineProperty(el, 'clientWidth', { value: 200, configurable: true })
    Object.defineProperty(el, 'clientHeight', { value: 100, configurable: true })
    Object.defineProperty(el, 'scrollTop', { value: scrollTop, configurable: true, writable: true })
    Object.defineProperty(el, 'scrollLeft', { value: scrollLeft, configurable: true, writable: true })
    Object.defineProperty(el, 'getBoundingClientRect', {
        value: () => ({ left: 0, top: 0, right: 200, bottom: 100, width: 200, height: 100, x: 0, y: 0, toJSON: () => ({}) }),
        configurable: true
    })
    return el
}

suite('DragAutoScroller', () => {
    let clock: sinon.SinonFakeTimers

    setup(() => {
        clock = sinon.useFakeTimers()
    })

    teardown(() => {
        clock.restore()
        sinon.restore()
    })

    // A drag in the middle of the grid must not move it
    test('does nothing while the pointer is away from the edges', () => {
        // Setup
        const area = scrollArea(0, 0)
        const onFrame = sinon.spy()
        const scroller = new DragAutoScroller(area, onFrame)

        // Exercise
        scroller.start('both', 100, 50)
        clock.tick(FRAME_MS * 3)

        // Verify
        expect(area.scrollTop).to.equal(0)
        expect(area.scrollLeft).to.equal(0)
        expect(onFrame.called).to.equal(false)
    })

    // With the pointer held still past the bottom edge, the grid keeps scrolling and the selection keeps growing
    test('scrolls down every frame below the bottom edge and extends at the last pointer position', () => {
        // Setup
        const area = scrollArea(0, 0)
        const onFrame = sinon.spy()
        const scroller = new DragAutoScroller(area, onFrame)

        // Exercise
        scroller.start('both', 100, 110)
        clock.tick(FRAME_MS)
        const afterOne = area.scrollTop
        clock.tick(FRAME_MS)

        // Verify
        expect(afterOne).to.be.greaterThan(0)
        expect(area.scrollTop).to.equal(afterOne * 2)
        expect(area.scrollLeft).to.equal(0)
        expect(onFrame.callCount).to.equal(2)
        expect(onFrame.alwaysCalledWithExactly(100, 110)).to.equal(true)
    })

    test('scrolls up near the top edge', () => {
        // Setup
        const area = scrollArea(500, 0)
        const scroller = new DragAutoScroller(area, sinon.spy())

        // Exercise
        scroller.start('both', 100, 2)
        clock.tick(FRAME_MS)

        // Verify
        expect(area.scrollTop).to.be.lessThan(500)
    })

    test('speed is capped however far past the edge the pointer goes', () => {
        // Setup
        const area = scrollArea(0, 0)
        const scroller = new DragAutoScroller(area, sinon.spy())

        // Exercise
        scroller.start('both', 100, 5000)
        clock.tick(FRAME_MS)

        // Verify
        expect(area.scrollTop).to.equal(AUTO_SCROLL_MAX_SPEED_PX)
    })

    // A row-header drag selects whole rows, so scrolling sideways would only move the view away
    test('a rows-only drag never scrolls sideways', () => {
        // Setup
        const area = scrollArea(0, 0)
        const scroller = new DragAutoScroller(area, sinon.spy())

        // Exercise: past the right edge and below the bottom edge
        scroller.start('rows', 400, 150)
        clock.tick(FRAME_MS)

        // Verify
        expect(area.scrollLeft).to.equal(0)
        expect(area.scrollTop).to.be.greaterThan(0)
    })

    // A column-header drag starts above the scroll area and must never scroll it up or down
    test('a columns-only drag never scrolls up or down', () => {
        // Setup
        const area = scrollArea(300, 0)
        const scroller = new DragAutoScroller(area, sinon.spy())

        // Exercise: above the top edge and past the right edge
        scroller.start('cols', 400, -12)
        clock.tick(FRAME_MS)

        // Verify
        expect(area.scrollTop).to.equal(300)
        expect(area.scrollLeft).to.be.greaterThan(0)
    })

    test('moving the pointer back to the middle stops the scrolling', () => {
        // Setup
        const area = scrollArea(0, 0)
        const scroller = new DragAutoScroller(area, sinon.spy())
        scroller.start('both', 100, 110)
        clock.tick(FRAME_MS)
        const scrolled = area.scrollTop

        // Exercise
        scroller.updatePointer(100, 50)
        clock.tick(FRAME_MS * 3)

        // Verify
        expect(area.scrollTop).to.equal(scrolled)
    })

    // A wheel scroll during a drag re-runs hit-testing at the last pointer position
    test('refreshFromLastPointer re-runs hit-testing at the last position while tracking, and not otherwise', () => {
        // Setup
        const area = scrollArea(0, 0)
        const onFrame = sinon.spy()
        const scroller = new DragAutoScroller(area, onFrame)
        scroller.refreshFromLastPointer()
        scroller.start('both', 60, 40)

        // Exercise
        scroller.refreshFromLastPointer()

        // Verify
        expect(onFrame.calledOnceWithExactly(60, 40)).to.equal(true)
    })

    // The loop must not outlive the drag or the renderer
    for (const ending of ['stop', 'dispose'] as const) {
        test(`${ending} ends the frame loop and tracking`, () => {
            // Setup
            const area = scrollArea(0, 0)
            const onFrame = sinon.spy()
            const scroller = new DragAutoScroller(area, onFrame)
            scroller.start('both', 100, 110)

            // Exercise
            scroller[ending]()
            clock.tick(FRAME_MS * 3)
            scroller.refreshFromLastPointer()

            // Verify
            expect(area.scrollTop).to.equal(0)
            expect(onFrame.called).to.equal(false)
            expect(scroller.isTracking()).to.equal(false)
        })
    }
})
