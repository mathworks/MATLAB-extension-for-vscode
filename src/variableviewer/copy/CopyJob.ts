// Copyright 2026 The MathWorks, Inc.

// Runs in the extension host. Its dependencies come in through CopyJobPorts, so it imports neither vscode
// nor Node modules and can be unit-tested directly.

import { MAX_COPY_CHARS } from './CopyCriteria'
import { BLOCK_CHARS, CopyBand, CopyBlock, CopyPlanner, OVERSIZE_FACTOR, assembleBand } from './CopyPlan'
import { ResolvedCopySelection, countPositions } from './CopyTypes'
import { TsvSerializer, measureTsv } from './TsvSerializer'

/** What the job needs from the outside world. */
export interface CopyJobPorts {
    /** Sends one slice request to MATLAB. */
    readonly requestSlice: (block: CopyBlock) => void
    /** Writes the finished text to the clipboard. */
    readonly writeClipboard: (text: string) => PromiseLike<void>
    /** Selected rows copied so far, after each band, for the progress notification. */
    readonly onProgress: (rowsDone: number) => void
    /** The clipboard guard's second check: whether this job is still the active copy, so a replaced job never writes. */
    readonly isCurrent: () => boolean
}

/** Why a copy failed. Never carries data values, so it is safe to show and to log. */
export type CopyFailureKind = 'blockError' | 'incompleteData' | 'overLimit' | 'clipboard' | 'disconnected'

/**
 * How a job ended. Only failures whose reason comes from outside (MATLAB, the clipboard) carry a message;
 * the others carry none, so the host words them in the user's language.
 */
export type CopyJobResult =
    | { readonly kind: 'copied', readonly chars: number }
    | { readonly kind: 'cancelled' }
    | { readonly kind: 'failed', readonly failure: Extract<CopyFailureKind, 'blockError' | 'clipboard'>, readonly message: string }
    | { readonly kind: 'failed', readonly failure: Extract<CopyFailureKind, 'incompleteData' | 'overLimit' | 'disconnected'> }

/** A slice as MATLAB returned it. */
export interface CopySliceData {
    readonly startRow: number
    readonly startCol: number
    readonly data: ReadonlyArray<readonly string[]>
}

/**
 * One sliced copy. It pulls: the next slice is requested only when the previous one has arrived, so a
 * cancel takes effect by simply not asking again, and MATLAB runs other work between slices. MATLAB
 * never builds the whole copy text, only one slice at a time, and each slice is kept far below the size
 * at which MATLAB starts to hang.
 */
export class CopyJob {
    private readonly planner: CopyPlanner
    private readonly serializer: TsvSerializer
    private readonly done: Promise<CopyJobResult>
    private resolveDone: ((result: CopyJobResult) => void) | null = null
    private band: CopyBand | null = null
    private slices: Array<ReadonlyArray<readonly string[]>> = []
    private rowsDone: number = 0
    private finished: boolean = false
    private started: boolean = false

    /**
     * @param selection - The frozen selection.
     * @param estimatedChars - The criteria check's estimate, used to size the slices.
     * @param eol - Line ending between rows.
     * @param ports - The job's dependencies.
     */
    constructor (
        selection: ResolvedCopySelection,
        estimatedChars: number,
        eol: string,
        private readonly ports: CopyJobPorts
    ) {
        const cells = countPositions(selection.rows) * countPositions(selection.cols)
        this.planner = new CopyPlanner(selection, cells > 0 ? estimatedChars / cells : 1)
        this.serializer = new TsvSerializer(eol)
        this.done = new Promise<CopyJobResult>(resolve => { this.resolveDone = resolve })
    }

    /** Selected rows in the copy, for progress. */
    get totalRows (): number {
        return this.planner.totalSelectedRows
    }

    /** Selected rows copied so far. */
    get rowsCopied (): number {
        return this.rowsDone
    }

    /** Whether at least one slice has arrived, so progress can stop saying "Waiting for MATLAB…". */
    get hasReceivedSlice (): boolean {
        return this.rowsDone > 0 || this.slices.length > 0
    }

    /** Whether the job has ended, in any way. */
    get isFinished (): boolean {
        return this.finished
    }

    /**
     * Requests the first slice. Calling it again does nothing.
     * @returns A promise that resolves once, when the job ends in any way.
     */
    start (): Promise<CopyJobResult> {
        if (!this.started) {
            this.started = true
            this.nextBand()
        }
        return this.done
    }

    /**
     * Takes a slice from MATLAB. A slice that isn't the one requested is ignored, so a late slice from a
     * superseded request can't land in the wrong place.
     * @param slice - The cells MATLAB returned.
     */
    receiveSlice (slice: CopySliceData): void {
        if (this.finished || this.band == null) return
        const expected = this.band.blocks[this.slices.length]
        if (expected == null || slice.startRow !== expected.startRow || slice.startCol !== expected.startCol) return

        // A slice well over budget means the estimate was low; later bands are made smaller
        if (measureTsv(slice.data, 1) > BLOCK_CHARS * OVERSIZE_FACTOR) this.planner.shrinkBands()

        this.slices.push(slice.data)
        if (this.slices.length < this.band.blocks.length) {
            this.ports.requestSlice(this.band.blocks[this.slices.length])
            return
        }
        this.completeBand(this.band)
    }

    /**
     * MATLAB couldn't produce a slice. The clipboard is left unchanged, so the user keeps what they had
     * rather than a partial copy.
     * @param message - MATLAB's reason, shown to the user.
     */
    receiveError (message: string): void {
        this.finish({ kind: 'failed', failure: 'blockError', message })
    }

    /** Stops the copy. No further slice is requested and the clipboard is not written. */
    cancel (): void {
        this.finish({ kind: 'cancelled' })
    }

    /** MATLAB disconnected mid-copy, so the remaining slices will never arrive. */
    failDisconnected (): void {
        this.finish({ kind: 'failed', failure: 'disconnected' })
    }

    private completeBand (band: CopyBand): void {
        let rows: string[][]
        try {
            rows = assembleBand(band, this.planner.columnPieces, this.slices)
        } catch {
            // assembleBand's error text is for developers; the user is told in their language that the data was incomplete
            this.finish({ kind: 'failed', failure: 'incompleteData' })
            return
        }
        this.serializer.appendRows(rows)
        // The estimate can be wrong; stop as soon as the text received passes the limit the estimate was checked against
        if (this.serializer.length > MAX_COPY_CHARS) {
            this.finish({ kind: 'failed', failure: 'overLimit' })
            return
        }
        this.rowsDone += band.selectedRows
        this.ports.onProgress(this.rowsDone)
        this.nextBand()
    }

    private nextBand (): void {
        this.slices = []
        this.band = this.planner.nextBand()
        if (this.band == null) {
            void this.writeResult()
            return
        }
        this.ports.requestSlice(this.band.blocks[0])
    }

    private async writeResult (): Promise<void> {
        // Clipboard guard: never write for a cancelled or superseded copy
        if (this.finished || !this.ports.isCurrent()) {
            this.finish({ kind: 'cancelled' })
            return
        }
        const text = this.serializer.finish()
        try {
            await this.ports.writeClipboard(text)
        } catch (e) {
            this.finish({ kind: 'failed', failure: 'clipboard', message: e instanceof Error ? e.message : String(e) })
            return
        }
        this.finish({ kind: 'copied', chars: text.length })
    }

    private finish (result: CopyJobResult): void {
        if (this.finished) return
        this.finished = true
        this.band = null
        this.slices = []
        this.resolveDone?.(result)
    }
}
