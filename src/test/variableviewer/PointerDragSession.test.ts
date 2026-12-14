// Copyright 2026 The MathWorks, Inc.

// Unit tests for PointerDragSession, the drag lifetime shared by selection drags and column resize.
// The point of the class is that a drag always ends exactly once, however it ends, and leaves no
// listeners or pointer capture behind, so a lost release can't leave a drag running.

import { expect } from 'chai'
import * as sinon from 'sinon'
import { PointerDragSession } from '../../variableviewer/grid/PointerDragSession'

const POINTER_ID = 7

function pointer (type: string, init: PointerEventInit): PointerEvent {
    return new PointerEvent(type, { bubbles: true, pointerId: POINTER_ID, ...init })
}

interface Harness {
    readonly target: HTMLElement
    readonly session: PointerDragSession
    readonly onMove: sinon.SinonSpy
    readonly onEnd: sinon.SinonSpy
}

function startSession (): Harness {
    const target = document.createElement('div')
    document.body.appendChild(target)
    const onMove = sinon.spy()
    const onEnd = sinon.spy()
    const session = new PointerDragSession(target, POINTER_ID, { onMove, onEnd })
    return { target, session, onMove, onEnd }
}

suite('PointerDragSession', () => {
    teardown(() => {
        sinon.restore()
        document.body.innerHTML = ''
    })

    // Capture is what keeps moves and the release coming to the target when the pointer leaves the webview
    test('starting a session captures the pointer on the target', () => {
        // Exercise
        const { target } = startSession()

        // Verify
        expect(target.hasPointerCapture(POINTER_ID)).to.equal(true)
    })

    test('a move with only the primary button held reports the client position', () => {
        // Setup
        const { target, onMove } = startSession()

        // Exercise
        target.dispatchEvent(pointer('pointermove', { buttons: 1, clientX: 30, clientY: 40 }))

        // Verify
        expect(onMove.calledOnceWithExactly(30, 40)).to.equal(true)
    })

    // Each way a drag can end: a release, the browser cancelling the pointer, capture being taken away,
    // a move with no button (the release was lost), a move with a second button pressed, or an early end()
    const endings: ReadonlyArray<{ readonly name: string, readonly end: (h: Harness) => void }> = [
        { name: 'pointerup', end: h => h.target.dispatchEvent(pointer('pointerup', { buttons: 0 })) },
        { name: 'pointercancel', end: h => h.target.dispatchEvent(pointer('pointercancel', { buttons: 0 })) },
        { name: 'lostpointercapture', end: h => h.target.dispatchEvent(pointer('lostpointercapture', {})) },
        { name: 'a move with no button held (lost release)', end: h => h.target.dispatchEvent(pointer('pointermove', { buttons: 0 })) },
        { name: 'a move with a second button held (buttons === 3)', end: h => h.target.dispatchEvent(pointer('pointermove', { buttons: 3 })) },
        { name: 'end()', end: h => h.session.end() }
    ]

    for (const c of endings) {
        test(`ends exactly once on ${c.name}, releasing capture and removing its listeners`, () => {
            // Setup
            const harness = startSession()

            // Exercise: end, then try every other ending and a move, which must all be ignored
            c.end(harness)
            for (const other of endings) other.end(harness)
            harness.target.dispatchEvent(pointer('pointermove', { buttons: 1, clientX: 5, clientY: 5 }))

            // Verify
            expect(harness.onEnd.callCount).to.equal(1)
            expect(harness.onMove.called).to.equal(false)
            expect(harness.target.hasPointerCapture(POINTER_ID)).to.equal(false)
        })
    }

    // Another pointer (a second mouse, a pen) must neither move nor end this drag
    test('events from another pointer are ignored', () => {
        // Setup
        const { target, onMove, onEnd } = startSession()

        // Exercise
        target.dispatchEvent(new PointerEvent('pointermove', { pointerId: POINTER_ID + 1, buttons: 1, clientX: 1, clientY: 1 }))
        target.dispatchEvent(new PointerEvent('pointerup', { pointerId: POINTER_ID + 1, buttons: 0 }))

        // Verify
        expect(onMove.called).to.equal(false)
        expect(onEnd.called).to.equal(false)
        expect(target.hasPointerCapture(POINTER_ID)).to.equal(true)
    })

    // A browser throws from setPointerCapture when the pointer is no longer active; the session must
    // still work and still end
    test('a failed pointer capture still leaves a session that ends normally', () => {
        // Setup
        const target = document.createElement('div')
        sinon.stub(target, 'setPointerCapture').throws(new Error('NotFoundError'))
        const onEnd = sinon.spy()

        // Exercise
        const session = new PointerDragSession(target, POINTER_ID, { onMove: sinon.spy(), onEnd })
        target.dispatchEvent(pointer('pointerup', { buttons: 0 }))
        session.end()

        // Verify
        expect(onEnd.callCount).to.equal(1)
    })
})
