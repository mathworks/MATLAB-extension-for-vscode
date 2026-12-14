// Copyright 2026 The MathWorks, Inc.

// Unit tests for CopyJob, one copy fetched from MATLAB in slices. The ports are fakes, so each test
// drives MATLAB's side by hand: which slice is requested, what comes back, and when. The clipboard must
// never be written for a cancelled, superseded or failed copy, so it never holds partial or stale text.

import { expect } from 'chai'
import { Interval } from '../../variableviewer/grid/AxisSelection'
import { CopyBlock } from '../../variableviewer/copy/CopyPlan'
import { CopyJob, CopyJobPorts, CopyJobResult } from '../../variableviewer/copy/CopyJob'
import { ResolvedCopySelection } from '../../variableviewer/copy/CopyTypes'

const iv = (start: number, end: number): Interval => ({ start, end })

function selection (rows: readonly Interval[], cols: readonly Interval[]): ResolvedCopySelection {
    return { varName: 'x', numRows: 1000, numCols: 1000, rows, cols }
}

interface FakePorts extends CopyJobPorts {
    readonly requests: CopyBlock[]
    readonly written: string[]
    readonly progress: number[]
    current: boolean
    clipboardFails: boolean
}

function fakePorts (): FakePorts {
    const ports: FakePorts = {
        requests: [],
        written: [],
        progress: [],
        current: true,
        clipboardFails: false,
        requestSlice: (block: CopyBlock) => { ports.requests.push(block) },
        writeClipboard: (text: string) => {
            if (ports.clipboardFails) return Promise.reject(new Error('clipboard unavailable'))
            ports.written.push(text)
            return Promise.resolve()
        },
        onProgress: (rowsDone: number) => { ports.progress.push(rowsDone) },
        isCurrent: () => ports.current
    }
    return ports
}

/** The slice MATLAB would return for a request: cells named by their position. */
function answer (block: CopyBlock): { startRow: number, startCol: number, data: string[][] } {
    const data: string[][] = []
    for (let r = 0; r < block.numRows; r++) {
        const row: string[] = []
        for (let c = 0; c < block.numCols; c++) row.push(`${block.startRow + r}.${block.startCol + c}`)
        data.push(row)
    }
    return { startRow: block.startRow, startCol: block.startCol, data }
}

/** Answers every request as it comes, until the job stops asking. */
function answerAll (job: CopyJob, ports: FakePorts): void {
    for (let i = 0; i < ports.requests.length; i++) job.receiveSlice(answer(ports.requests[i]))
}

/**
 * 100,000 estimated characters per cell gives 5-row bands, so a few rows already need several slices.
 * @param rows - Selected rows.
 * @param cols - Selected columns.
 */
function bandedJob (rows: readonly Interval[], cols: readonly Interval[], ports: FakePorts): CopyJob {
    const sel = selection(rows, cols)
    const cells = (rows[rows.length - 1].end - rows[0].start + 1) * (cols[cols.length - 1].end - cols[0].start + 1)
    return new CopyJob(sel, cells * 100_000, '\n', ports)
}

suite('CopyJob', () => {
    test('pulls one slice at a time, so a cancel takes effect by not asking again', () => {
        const ports = fakePorts()
        const job = bandedJob([iv(1, 12)], [iv(1, 1)], ports)
        void job.start()
        expect(ports.requests).to.have.length(1)
        job.receiveSlice(answer(ports.requests[0]))
        expect(ports.requests).to.have.length(2)
    })

    test('copies exactly the selected cells as tab-separated text, gaps left out', async () => {
        const ports = fakePorts()
        const job = new CopyJob(selection([iv(1, 1), iv(3, 3)], [iv(1, 1), iv(3, 3)]), 32, '\r\n', ports)
        const done = job.start()
        answerAll(job, ports)
        const result: CopyJobResult = await done
        expect(ports.written).to.deep.equal(['1.1\t1.3\r\n3.1\t3.3'])
        expect(result).to.deep.equal({ kind: 'copied', chars: ports.written[0].length })
    })

    // A row wider than one slice's budget is split into column pieces. The job must ask for each piece
    // of a band in turn and only move to the next band once all of them have arrived, or wide copies stall.
    // 100,000 characters per cell gives 5-column pieces and 1-row bands here
    test('a row wider than one slice is fetched piece by piece and joined into whole rows', async () => {
        // Setup
        const ports = fakePorts()
        const job = bandedJob([iv(1, 2)], [iv(1, 10)], ports)

        // Exercise
        const done = job.start()
        answerAll(job, ports)
        const result: CopyJobResult = await done

        // Verify
        expect(ports.requests.map(r => [r.startRow, r.startCol, r.numRows, r.numCols])).to.deep.equal([
            [1, 1, 1, 5], [1, 6, 1, 5], [2, 1, 1, 5], [2, 6, 1, 5]
        ])
        expect(ports.written).to.deep.equal([
            '1.1\t1.2\t1.3\t1.4\t1.5\t1.6\t1.7\t1.8\t1.9\t1.10\n2.1\t2.2\t2.3\t2.4\t2.5\t2.6\t2.7\t2.8\t2.9\t2.10'
        ])
        expect(result.kind).to.equal('copied')
    })

    // A duplicate answer for the first piece must not be taken as the second, or the first piece's
    // cells would be copied into the second piece's columns
    test('a repeated answer for the first piece is not taken as the second', async () => {
        // Setup
        const ports = fakePorts()
        const job = bandedJob([iv(1, 1)], [iv(1, 10)], ports)
        const done = job.start()
        const firstPiece = answer(ports.requests[0])
        job.receiveSlice(firstPiece)

        // Exercise
        job.receiveSlice(firstPiece)

        // Verify: still waiting for the second piece, and answering it completes the copy correctly
        expect(ports.requests).to.have.length(2)
        expect(job.isFinished).to.equal(false)
        job.receiveSlice(answer(ports.requests[1]))
        await done
        expect(ports.written).to.deep.equal(['1.1\t1.2\t1.3\t1.4\t1.5\t1.6\t1.7\t1.8\t1.9\t1.10'])
    })

    test('reports exact selected rows after each band, reaching the total', async () => {
        const ports = fakePorts()
        const job = bandedJob([iv(1, 12)], [iv(1, 1)], ports)
        const done = job.start()
        answerAll(job, ports)
        await done
        expect(ports.progress).to.deep.equal([5, 10, 12])
        expect(job.totalRows).to.equal(12)
    })

    test('a cancel stops requests and never writes the clipboard', async () => {
        const ports = fakePorts()
        const job = bandedJob([iv(1, 12)], [iv(1, 1)], ports)
        const done = job.start()
        job.cancel()
        job.receiveSlice(answer(ports.requests[0]))
        expect(await done).to.deep.equal({ kind: 'cancelled' })
        expect(ports.requests).to.have.length(1)
        expect(ports.written).to.have.length(0)
    })

    test('a job that is no longer the active copy skips the write, even when every slice arrived', async () => {
        const ports = fakePorts()
        const job = bandedJob([iv(1, 3)], [iv(1, 1)], ports)
        const done = job.start()
        ports.current = false
        answerAll(job, ports)
        expect(await done).to.deep.equal({ kind: 'cancelled' })
        expect(ports.written).to.have.length(0)
    })

    test('a slice error fails the copy and leaves the clipboard unchanged', async () => {
        const ports = fakePorts()
        const job = bandedJob([iv(1, 12)], [iv(1, 1)], ports)
        const done = job.start()
        job.receiveError('Requested page starts outside array bounds.')
        expect(await done).to.deep.equal({ kind: 'failed', failure: 'blockError', message: 'Requested page starts outside array bounds.' })
        expect(ports.written).to.have.length(0)
    })

    test('a short slice fails the copy rather than copying fewer rows, for example after the variable shrank', async () => {
        const ports = fakePorts()
        const job = bandedJob([iv(1, 3)], [iv(1, 1)], ports)
        const done = job.start()
        const request = ports.requests[0]
        job.receiveSlice({ startRow: request.startRow, startCol: request.startCol, data: [['1.1']] })
        const result = await done
        expect(result.kind).to.equal('failed')
        expect(ports.written).to.have.length(0)
    })

    test('a slice for a different position is ignored, so a late answer cannot land in the wrong place', () => {
        const ports = fakePorts()
        const job = bandedJob([iv(1, 12)], [iv(1, 1)], ports)
        void job.start()
        job.receiveSlice({ startRow: 99, startCol: 1, data: [['stray']] })
        expect(ports.requests).to.have.length(1)
        expect(job.hasReceivedSlice).to.equal(false)
    })

    test('a slice far over the character budget makes the following bands smaller', () => {
        const ports = fakePorts()
        const job = bandedJob([iv(1, 12)], [iv(1, 1)], ports)
        void job.start()
        const first = ports.requests[0]
        const huge = 'x'.repeat(250_000)
        job.receiveSlice({ startRow: first.startRow, startCol: first.startCol, data: [[huge], [huge], [huge], [huge], [huge]] })
        expect(first.numRows).to.equal(5)
        expect(ports.requests[1].numRows).to.equal(2)
    })

    test('a clipboard failure is reported as a failure, not as copied', async () => {
        const ports = fakePorts()
        ports.clipboardFails = true
        const job = bandedJob([iv(1, 2)], [iv(1, 1)], ports)
        const done = job.start()
        answerAll(job, ports)
        expect(await done).to.deep.equal({ kind: 'failed', failure: 'clipboard', message: 'clipboard unavailable' })
    })

    test('MATLAB disconnecting mid-copy fails it, because the remaining slices will never arrive', async () => {
        const ports = fakePorts()
        const job = bandedJob([iv(1, 12)], [iv(1, 1)], ports)
        const done = job.start()
        job.failDisconnected()
        expect((await done).kind).to.equal('failed')
        expect(job.isFinished).to.equal(true)
    })

    test('start can be called again without sending a second request', () => {
        const ports = fakePorts()
        const job = bandedJob([iv(1, 12)], [iv(1, 1)], ports)
        void job.start()
        void job.start()
        expect(ports.requests).to.have.length(1)
    })
})
