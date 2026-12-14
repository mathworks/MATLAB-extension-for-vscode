// Copyright 2026 The MathWorks, Inc.

// Extension host only: uses the vscode API. The webview bundle must never import this file.

import * as vscode from 'vscode'
import { ExtToVVWebview, VVClientRequest } from '../types'
import { MAX_COPY_CHARS, PROGRESS_DELAY_MS } from './CopyCriteria'
import { CopyJob, CopyJobResult, CopySliceData } from './CopyJob'
import {
    COPY_AS_EXPRESSION, COPY_CANCELLED, INCOMPLETE_DATA, NOT_CONNECTED, PREVIOUS_CANCELLED, WAITING_FOR_MATLAB,
    copiedAnnouncement, copiedExpressionMessage, copiedNotification, copyFailedMessage, copyingMessage,
    overLimitMessage, progressMessage, replacedMessage, tooLargeMessage
} from './CopyMessages'
import { CopyProgressMode, CopyRefusalReason, CopySummary, ResolvedCopySelection } from './CopyTypes'
import { TsvSerializer } from './TsvSerializer'

/** Progress text is updated at most this often, so a fast copy doesn't flood the notification. */
export const PROGRESS_UPDATE_MS = 250

/** What the controller needs from the panel manager. */
export interface CopyControllerPorts {
    readonly sendRequest: (request: VVClientRequest) => void
    readonly postToPanel: (varName: string, message: ExtToVVWebview) => void
    /** Line ending between rows: the host platform's (os.EOL). */
    readonly eol: string
}

/** Why a copy that didn't finish was cancelled; decides what the user is told. */
type CancelReason = 'user' | 'replaced'

/** An open progress notification. */
interface ProgressHandle {
    report: (message: string, percent: number) => void
    close: () => void
}

/** The one running sliced copy. Only one runs at a time across every panel. */
interface ActiveCopy {
    readonly id: number
    readonly varName: string
    readonly summary: CopySummary
    readonly estimatedChars: number
    readonly job: CopyJob
    /** The copy replaced a running one, so its notification title says so. */
    readonly replacedPrevious: boolean
    cancelReason: CancelReason | null
    progress: ProgressHandle | null
    delayTimer: ReturnType<typeof setTimeout> | null
    lastProgressUpdate: number
}

/**
 * Owns every copy in the extension host: one active copy at a time, copy IDs, routing of
 * slices, the progress notification and result messages. Instant copies go through it too, so a slower
 * copy that finishes later can never overwrite a newer one. A sliced copy reads from a snapshot MATLAB
 * takes when the copy starts, so changing the variable or closing its panel doesn't affect the copy.
 */
export class CopyController {
    private active: ActiveCopy | null = null
    private nextId: number = 1

    constructor (private readonly ports: CopyControllerPorts) {}

    /**
     * Instant copy: the cells were all loaded, so the text is built and written at once.
     * @param varName - The variable the cells come from.
     * @param rows - The selected cells.
     * @param summary - Wording for the result.
     */
    copyCells (varName: string, rows: ReadonlyArray<readonly string[]>, summary: CopySummary): void {
        this.cancelActive('replaced')
        const serializer = new TsvSerializer(this.ports.eol)
        serializer.appendRows(rows)
        this.writeThenAnnounce(varName, serializer.finish(), copiedAnnouncement(summary))
    }

    /**
     * Sliced copy: fetches the selection from MATLAB a slice at a time.
     * @param varName - The variable to copy from.
     * @param selection - The frozen selection.
     * @param estimatedChars - The criteria check's size estimate.
     * @param progress - When the progress notification appears.
     * @param summary - Wording for messages.
     */
    startCopy (varName: string, selection: ResolvedCopySelection, estimatedChars: number, progress: CopyProgressMode, summary: CopySummary): void {
        const replacedPrevious = this.cancelActive('replaced')
        const id = this.nextId++
        const job = new CopyJob(selection, estimatedChars, this.ports.eol, {
            requestSlice: block => this.ports.sendRequest({ type: 'QueryCopyBlock', varName, copyId: id, ...block }),
            writeClipboard: text => vscode.env.clipboard.writeText(text),
            onProgress: () => this.updateProgress(entry),
            isCurrent: () => this.active?.id === id
        })
        const entry: ActiveCopy = {
            id,
            varName,
            summary,
            estimatedChars,
            job,
            replacedPrevious,
            cancelReason: null,
            progress: null,
            delayTimer: null,
            lastProgressUpdate: 0
        }
        this.active = entry

        if (progress === 'immediate') {
            this.openProgress(entry)
        } else {
            entry.delayTimer = setTimeout(() => {
                entry.delayTimer = null
                if (!entry.job.isFinished) this.openProgress(entry)
            }, PROGRESS_DELAY_MS)
        }
        void job.start().then(result => this.onJobEnded(entry, result))
    }

    /**
     * The criteria check refused a copy, because it was too large or needed MATLAB while MATLAB was
     * disconnected. The error offers Copy as Expression, which is
     * always possible because it copies a reference, not values.
     * @param varName - The variable the copy was for.
     * @param reason - Why it was refused.
     * @param estimatedChars - The estimated size, for the "too large" message.
     * @param expression - The selection expression offered instead.
     */
    refuse (varName: string, reason: CopyRefusalReason, estimatedChars: number, expression: string): void {
        this.cancelActive('replaced')
        const message = reason === 'tooLarge' ? tooLargeMessage(estimatedChars) : NOT_CONNECTED
        void vscode.window.showErrorMessage(message, COPY_AS_EXPRESSION).then(choice => {
            if (choice === COPY_AS_EXPRESSION) this.copyExpression(varName, expression)
        })
    }

    /**
     * Copy as Expression: instant at any size, and never asks MATLAB for data.
     * @param varName - The variable the expression refers to.
     * @param expression - The full selection expression.
     */
    copyExpression (varName: string, expression: string): void {
        this.cancelActive('replaced')
        this.writeThenAnnounce(varName, expression, copiedExpressionMessage(expression))
    }

    /**
     * Esc in the grid. Only the panel's own copy is cancelled.
     * @param varName - The panel's variable.
     */
    cancelFromPanel (varName: string): void {
        if (this.active?.varName === varName) this.cancelEntry(this.active, 'user')
    }

    /**
     * A copy slice arrived. One for a copy that isn't active is dropped, so a cancelled or replaced copy
     * can't mix its cells into the current one.
     * @param copyId - The copy the slice belongs to.
     * @param slice - The cells.
     */
    onSlice (copyId: number, slice: CopySliceData): void {
        if (this.active?.id === copyId) this.active.job.receiveSlice(slice)
    }

    /**
     * MATLAB couldn't produce a slice.
     * @param copyId - The copy the slice belongs to.
     * @param message - MATLAB's reason.
     */
    onSliceError (copyId: number, message: string): void {
        if (this.active?.id === copyId) this.active.job.receiveError(message)
    }

    /** MATLAB disconnected, so the remaining slices of a running copy will never arrive. */
    onMatlabDisconnected (): void {
        this.active?.job.failDisconnected()
    }

    /** Stops any running copy without writing the clipboard, for example when the extension shuts down. */
    dispose (): void {
        this.cancelActive('replaced')
    }

    // ── Internals ───────────────────────────────────────────────────

    /** Cancels the active copy, if any. Returns whether there was one. */
    private cancelActive (reason: CancelReason): boolean {
        if (this.active == null) return false
        this.cancelEntry(this.active, reason)
        return true
    }

    private cancelEntry (entry: ActiveCopy, reason: CancelReason): void {
        if (entry.job.isFinished) return
        entry.cancelReason = reason
        // Cleared now rather than when the job's promise settles, so a new copy started in the same
        // tick is already the active one and the old job's clipboard guard fails
        if (this.active === entry) this.active = null
        entry.job.cancel()
    }

    private writeThenAnnounce (varName: string, text: string, announcement: string): void {
        vscode.env.clipboard.writeText(text).then(
            () => this.ports.postToPanel(varName, { type: 'copyAnnouncement', text: announcement }),
            (e: unknown) => { void vscode.window.showErrorMessage(copyFailedMessage(e instanceof Error ? e.message : String(e))) }
        )
    }

    private openProgress (entry: ActiveCopy): void {
        const title = entry.replacedPrevious ? replacedMessage(entry.summary) : copyingMessage(entry.summary)
        let reporter: vscode.Progress<{ message?: string, increment?: number }> | null = null
        let lastPercent = 0
        let closeTask: (() => void) | null = null
        let cancelSubscription: vscode.Disposable | null = null
        const taskDone = new Promise<void>(resolve => { closeTask = resolve })

        entry.progress = {
            report: (message: string, percent: number) => {
                reporter?.report({ message, increment: percent - lastPercent })
                lastPercent = percent
            },
            close: () => {
                // Dropped with the notification, rather than relying on VS Code to drop it with the token
                cancelSubscription?.dispose()
                cancelSubscription = null
                closeTask?.()
            }
        }

        void vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title, cancellable: true },
            (progress, token) => {
                reporter = progress
                cancelSubscription = token.onCancellationRequested(() => this.cancelEntry(entry, 'user'))
                this.reportNow(entry)
                return taskDone
            }
        )
    }

    private updateProgress (entry: ActiveCopy): void {
        const now = Date.now()
        if (now - entry.lastProgressUpdate < PROGRESS_UPDATE_MS) return
        entry.lastProgressUpdate = now
        this.reportNow(entry)
    }

    private reportNow (entry: ActiveCopy): void {
        if (entry.progress == null) return
        const done = entry.job.rowsCopied
        const total = entry.job.totalRows
        const percent = total > 0 ? Math.floor((done / total) * 100) : 0
        const message = entry.job.hasReceivedSlice ? progressMessage(entry.estimatedChars, done, total) : WAITING_FOR_MATLAB
        entry.progress.report(message, percent)
    }

    private onJobEnded (entry: ActiveCopy, result: CopyJobResult): void {
        if (entry.delayTimer != null) clearTimeout(entry.delayTimer)
        if (this.active === entry) this.active = null
        // However the copy ended, MATLAB no longer needs its snapshot of the variable
        this.ports.sendRequest({ type: 'ReleaseCopy', copyId: entry.id })
        const showedProgress = entry.progress != null
        if (result.kind === 'cancelled' && entry.cancelReason === 'replaced') entry.progress?.report(PREVIOUS_CANCELLED, 100)
        entry.progress?.close()
        // A newer copy for the same panel is already running; telling the panel "ended" now would stop Esc
        // from cancelling it
        if (this.active?.varName !== entry.varName) this.ports.postToPanel(entry.varName, { type: 'copyEnded' })
        this.reportResult(entry, result, showedProgress)
    }

    private reportResult (entry: ActiveCopy, result: CopyJobResult, showedProgress: boolean): void {
        switch (result.kind) {
            case 'copied':
                if (showedProgress) {
                    void vscode.window.showInformationMessage(copiedNotification(entry.summary))
                } else {
                    this.ports.postToPanel(entry.varName, { type: 'copyAnnouncement', text: copiedAnnouncement(entry.summary) })
                }
                return
            case 'failed':
                void vscode.window.showErrorMessage(this.failureMessage(result))
                return
            case 'cancelled':
                this.reportCancel(entry, showedProgress)
        }
    }

    private failureMessage (result: Extract<CopyJobResult, { kind: 'failed' }>): string {
        switch (result.failure) {
            case 'disconnected':
                return NOT_CONNECTED
            case 'overLimit':
                return overLimitMessage(MAX_COPY_CHARS)
            case 'incompleteData':
                return INCOMPLETE_DATA
            case 'blockError':
            case 'clipboard':
                return copyFailedMessage(result.message)
        }
    }

    private reportCancel (entry: ActiveCopy, showedProgress: boolean): void {
        // A replaced copy is followed by the new copy's own messages
        if (entry.cancelReason !== 'user') return
        if (showedProgress) {
            void vscode.window.showInformationMessage(COPY_CANCELLED)
        } else {
            this.ports.postToPanel(entry.varName, { type: 'copyAnnouncement', text: COPY_CANCELLED })
        }
    }
}
