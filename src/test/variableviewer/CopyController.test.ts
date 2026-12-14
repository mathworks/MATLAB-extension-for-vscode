// Copyright 2026 The MathWorks, Inc.

// Unit tests for CopyController, which owns every copy in the extension host. The
// vscode window and clipboard APIs are stubbed, so each test can check what the user is told and what
// reaches the clipboard. MATLAB's slices are answered by hand from the captured QueryCopyBlock requests.

import { expect } from 'chai'
import * as sinon from 'sinon'
import * as vscode from 'vscode'
import { CopyController } from '../../variableviewer/copy/CopyController'
import { PROGRESS_DELAY_MS } from '../../variableviewer/copy/CopyCriteria'
import { CopySummary, ResolvedCopySelection } from '../../variableviewer/copy/CopyTypes'
import { ExtToVVWebview, VVClientRequest } from '../../variableviewer/types'

type CopyBlockRequest = Extract<VVClientRequest, { type: 'QueryCopyBlock' }>

interface Harness {
    readonly controller: CopyController
    readonly requests: CopyBlockRequest[]
    /** Copy IDs whose MATLAB snapshot the controller released, in order. */
    readonly released: number[]
    readonly posted: Array<{ varName: string, message: ExtToVVWebview }>
    readonly written: string[]
    readonly progressTitles: string[]
    readonly progressReports: string[]
    readonly info: sinon.SinonStub
    readonly warning: sinon.SinonStub
    readonly error: sinon.SinonStub
    /** Fires the cancellation token of the most recent progress notification, like its Cancel button. */
    pressCancel: () => void
}

const SUMMARY: CopySummary = { rows: 2, cols: 1, entire: false, kind: 'array', description: 'row 1 column 1 to row 2 column 1' }

function selection (varName: string): ResolvedCopySelection {
    return { varName, numRows: 10, numCols: 10, rows: [{ start: 1, end: 2 }], cols: [{ start: 1, end: 1 }] }
}

function createHarness (): Harness {
    const requests: CopyBlockRequest[] = []
    const released: number[] = []
    const posted: Array<{ varName: string, message: ExtToVVWebview }> = []
    const written: string[] = []
    const progressTitles: string[] = []
    const progressReports: string[] = []
    let cancelHandler: (() => void) | null = null

    sinon.stub(vscode.env.clipboard, 'writeText').callsFake((text: string) => {
        written.push(text)
        return Promise.resolve()
    })
    sinon.stub(vscode.window, 'withProgress').callsFake((options: vscode.ProgressOptions, task: (progress: vscode.Progress<{ message?: string }>, token: vscode.CancellationToken) => Thenable<unknown>) => {
        progressTitles.push(options.title ?? '')
        const progress = { report: (value: { message?: string }) => { progressReports.push(value.message ?? '') } }
        const token = {
            isCancellationRequested: false,
            onCancellationRequested: (handler: () => void) => { cancelHandler = handler; return { dispose: () => {} } }
        } as unknown as vscode.CancellationToken
        return task(progress, token) as Thenable<never>
    })
    const info = sinon.stub(vscode.window, 'showInformationMessage').resolves(undefined)
    const warning = sinon.stub(vscode.window, 'showWarningMessage').resolves(undefined)
    const error = sinon.stub(vscode.window, 'showErrorMessage').resolves(undefined)

    const controller = new CopyController({
        sendRequest: (request: VVClientRequest) => {
            if (request.type === 'QueryCopyBlock') requests.push(request)
            if (request.type === 'ReleaseCopy') released.push(request.copyId)
        },
        postToPanel: (varName: string, message: ExtToVVWebview) => { posted.push({ varName, message }) },
        eol: '\n'
    })
    return {
        controller,
        requests,
        released,
        posted,
        written,
        progressTitles,
        progressReports,
        info,
        warning,
        error,
        pressCancel: () => cancelHandler?.()
    }
}

/** Lets promise callbacks (clipboard writes, job completion) run. */
async function settle (): Promise<void> {
    for (let i = 0; i < 5; i++) await Promise.resolve()
}

/** Answers a captured slice request the way MATLAB would. */
function answer (h: Harness, request: CopyBlockRequest): void {
    const data: string[][] = []
    for (let r = 0; r < request.numRows; r++) data.push([`v${request.startRow + r}`])
    h.controller.onSlice(request.copyId, { startRow: request.startRow, startCol: request.startCol, data })
}

function announcements (h: Harness): string[] {
    const out: string[] = []
    for (const p of h.posted) if (p.message.type === 'copyAnnouncement') out.push(p.message.text)
    return out
}

suite('CopyController', () => {
    let clock: sinon.SinonFakeTimers

    setup(() => {
        clock = sinon.useFakeTimers()
    })

    teardown(() => {
        clock.restore()
        sinon.restore()
    })

    test('instant copy writes the text with the host line ending and announces it in the grid', async () => {
        const h = createHarness()
        h.controller.copyCells('x', [['1', '2'], ['3', '4']], { ...SUMMARY, cols: 2 })
        await settle()
        expect(h.written).to.deep.equal(['1\t2\n3\t4'])
        expect(announcements(h)).to.deep.equal(['Copied 2 rows and 2 columns'])
        // A small copy finishes too fast for a notification to help, so none is shown
        expect(h.info.called).to.equal(false)
    })

    test('a large copy shows progress at once, fetches slices with its copy ID, and reports in a notification', async () => {
        const h = createHarness()
        h.controller.startCopy('x', selection('x'), 20, 'immediate', SUMMARY)
        expect(h.progressTitles).to.deep.equal(['Copying row 1 column 1 to row 2 column 1'])
        expect(h.progressReports[0]).to.equal('Waiting for MATLAB…')
        expect(h.requests).to.have.length(1)
        answer(h, h.requests[0])
        await settle()
        expect(h.written).to.deep.equal(['v1\nv2'])
        expect(h.info.calledWith('Copied 2 rows and 1 column to clipboard')).to.equal(true)
        expect(h.posted.some(p => p.message.type === 'copyEnded')).to.equal(true)
    })

    test('a small copy from MATLAB that finishes quickly shows no notification, only the grid announcement', async () => {
        const h = createHarness()
        h.controller.startCopy('x', selection('x'), 20, 'afterDelay', SUMMARY)
        answer(h, h.requests[0])
        await settle()
        clock.tick(PROGRESS_DELAY_MS)
        expect(h.progressTitles).to.have.length(0)
        expect(announcements(h)).to.deep.equal(['Copied 2 rows and 1 column'])
    })

    test('a small copy that takes longer than the delay gets a progress notification, so a busy MATLAB never looks like a hang', () => {
        const h = createHarness()
        h.controller.startCopy('x', selection('x'), 20, 'afterDelay', SUMMARY)
        clock.tick(PROGRESS_DELAY_MS - 1)
        expect(h.progressTitles).to.have.length(0)
        clock.tick(1)
        expect(h.progressTitles).to.have.length(1)
    })

    test('a slice for a copy that is no longer active is dropped', async () => {
        const h = createHarness()
        h.controller.startCopy('x', selection('x'), 20, 'afterDelay', SUMMARY)
        const stale = h.requests[0]
        h.controller.onSlice(stale.copyId + 1, { startRow: 1, startCol: 1, data: [['bad'], ['bad']] })
        await settle()
        expect(h.written).to.have.length(0)
    })

    test('a new copy cancels the running one, whose late slice then cannot reach the clipboard', async () => {
        const h = createHarness()
        h.controller.startCopy('x', selection('x'), 20, 'immediate', SUMMARY)
        const first = h.requests[0]
        h.controller.startCopy('x', selection('x'), 20, 'immediate', SUMMARY)
        answer(h, first)
        await settle()
        expect(h.written).to.have.length(0)
        expect(h.progressTitles[1]).to.equal('Previous copy cancelled. Copying row 1 column 1 to row 2 column 1')
        expect(h.progressReports).to.include('Previous copy cancelled')
    })

    test('an instant copy also cancels a running sliced copy, so the slower one never overwrites it', async () => {
        const h = createHarness()
        h.controller.startCopy('x', selection('x'), 20, 'immediate', SUMMARY)
        const slow = h.requests[0]
        h.controller.copyCells('x', [['fast']], { ...SUMMARY, rows: 1 })
        answer(h, slow)
        await settle()
        expect(h.written).to.deep.equal(['fast'])
    })

    test('the replaced copy does not tell the panel "ended" while its replacement for that panel is running, so Esc still works', async () => {
        const h = createHarness()
        h.controller.startCopy('x', selection('x'), 20, 'immediate', SUMMARY)
        h.controller.startCopy('x', selection('x'), 20, 'immediate', SUMMARY)
        await settle()
        expect(h.posted.filter(p => p.message.type === 'copyEnded')).to.have.length(0)
    })

    // MATLAB holds a snapshot of the variable for the length of a sliced copy, so every way a copy
    // ends must free it; otherwise MATLAB keeps a large variable's memory after the copy is over
    test('a finished copy releases its MATLAB snapshot', async () => {
        const h = createHarness()
        h.controller.startCopy('x', selection('x'), 20, 'immediate', SUMMARY)
        answer(h, h.requests[0])
        await settle()
        expect(h.written).to.have.length(1)
        expect(h.released).to.deep.equal([h.requests[0].copyId])
    })

    test('a failed copy releases its MATLAB snapshot', async () => {
        const h = createHarness()
        h.controller.startCopy('x', selection('x'), 20, 'immediate', SUMMARY)
        h.controller.onSliceError(h.requests[0].copyId, 'x is no longer shown as a grid.')
        await settle()
        expect(h.released).to.deep.equal([h.requests[0].copyId])
    })

    test('a cancelled copy releases its MATLAB snapshot', async () => {
        const h = createHarness()
        h.controller.startCopy('x', selection('x'), 20, 'immediate', SUMMARY)
        h.pressCancel()
        await settle()
        expect(h.released).to.deep.equal([h.requests[0].copyId])
    })

    // A replacing copy takes its own snapshot; the replaced copy's release names its own ID, so MATLAB
    // can tell it apart and keep the new snapshot
    test('a replaced copy releases its own snapshot, not the new one', async () => {
        const h = createHarness()
        h.controller.startCopy('x', selection('x'), 20, 'immediate', SUMMARY)
        h.controller.startCopy('y', selection('y'), 20, 'immediate', SUMMARY)
        await settle()
        expect(h.released).to.deep.equal([h.requests[0].copyId])
        expect(h.requests[1].copyId).to.not.equal(h.requests[0].copyId)
    })

    test('Esc in the panel cancels its copy; with progress showing, the result is a notification', async () => {
        const h = createHarness()
        h.controller.startCopy('x', selection('x'), 20, 'immediate', SUMMARY)
        h.controller.cancelFromPanel('x')
        await settle()
        expect(h.info.calledWith('Copy cancelled. Clipboard unchanged.')).to.equal(true)
    })

    test('Esc in another panel does not cancel this copy', async () => {
        const h = createHarness()
        h.controller.startCopy('x', selection('x'), 20, 'immediate', SUMMARY)
        h.controller.cancelFromPanel('y')
        answer(h, h.requests[0])
        await settle()
        expect(h.written).to.have.length(1)
    })

    test('Esc before a small copy shows progress is announced in the grid, not as a notification', async () => {
        const h = createHarness()
        h.controller.startCopy('x', selection('x'), 20, 'afterDelay', SUMMARY)
        h.controller.cancelFromPanel('x')
        await settle()
        expect(announcements(h)).to.deep.equal(['Copy cancelled. Clipboard unchanged.'])
        expect(h.info.called).to.equal(false)
    })

    test('the notification\'s Cancel button cancels the copy (G6)', async () => {
        const h = createHarness()
        h.controller.startCopy('x', selection('x'), 20, 'immediate', SUMMARY)
        h.pressCancel()
        answer(h, h.requests[0])
        await settle()
        expect(h.written).to.have.length(0)
    })

    test('a slice error is reported as a failure with MATLAB\'s reason', async () => {
        const h = createHarness()
        h.controller.startCopy('x', selection('x'), 20, 'immediate', SUMMARY)
        h.controller.onSliceError(h.requests[0].copyId, 'x is no longer shown as a grid.')
        await settle()
        expect(h.error.calledWith('Copy failed: x is no longer shown as a grid. Clipboard unchanged.')).to.equal(true)
    })

    test('MATLAB disconnecting mid-copy fails the copy', async () => {
        const h = createHarness()
        h.controller.startCopy('x', selection('x'), 20, 'immediate', SUMMARY)
        h.controller.onMatlabDisconnected()
        await settle()
        expect(h.error.calledWith('Copy failed: MATLAB is not connected. Clipboard unchanged.')).to.equal(true)
    })

    test('a too-large copy offers Copy as Expression, which copies the expression when chosen', async () => {
        const h = createHarness()
        h.error.resolves('Copy as Expression')
        h.controller.refuse('x', 'tooLarge', 1_200_000_000, 'x(:,:)')
        await settle()
        expect(h.error.calledWith('Too large to copy (about 1.2 GB). Use Copy as Expression.', 'Copy as Expression')).to.equal(true)
        expect(h.written).to.deep.equal(['x(:,:)'])
        expect(announcements(h)).to.deep.equal(['Copied expression x(:,:)'])
    })

    test('a refusal that is dismissed copies nothing', async () => {
        const h = createHarness()
        h.controller.refuse('x', 'unavailable', 100, 'x(1,1)')
        await settle()
        expect(h.error.calledWith('Copy failed: MATLAB is not connected. Clipboard unchanged.', 'Copy as Expression')).to.equal(true)
        expect(h.written).to.have.length(0)
    })

    test('Copy as Expression from the menu copies at once and announces it in the grid', async () => {
        const h = createHarness()
        h.controller.copyExpression('x', 'x([1,3:5],:)')
        await settle()
        expect(h.written).to.deep.equal(['x([1,3:5],:)'])
        expect(announcements(h)).to.deep.equal(['Copied expression x([1,3:5],:)'])
    })
})
