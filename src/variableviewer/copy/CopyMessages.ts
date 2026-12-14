// Copyright 2026 The MathWorks, Inc.

// Extension host only: uses vscode.l10n. The webview bundle must never import this file; its one copy
// message ("Nothing to copy") is localized in webview-grid.ts with @vscode/l10n instead.
// Every message is a whole sentence with placeholders, so translators never see a fragment.

import * as vscode from 'vscode'
import { CopySummary } from './CopyTypes'

export const COPY_CANCELLED: string = vscode.l10n.t('Copy cancelled. Clipboard unchanged.')
export const NOT_CONNECTED: string = vscode.l10n.t('Copy failed: MATLAB is not connected. Clipboard unchanged.')
export const INCOMPLETE_DATA: string = vscode.l10n.t('Copy failed: MATLAB returned incomplete data. Clipboard unchanged.')
export const WAITING_FOR_MATLAB: string = vscode.l10n.t('Waiting for MATLAB…')
export const COPY_AS_EXPRESSION: string = vscode.l10n.t({
    message: 'Copy as Expression',
    comment: 'Button on a copy error notification. Copies a MATLAB indexing expression for the selection instead of its values.'
})
export const PREVIOUS_CANCELLED: string = vscode.l10n.t({
    message: 'Previous copy cancelled',
    comment: 'Shown in a copy\'s progress notification just before it closes, because a newer copy replaced it.'
})

/**
 * A character count as a size. Clipboard text is mostly one byte per character, and decimal units
 * match the thresholds (1 MB = 1,000,000 characters).
 * @param chars - Number of characters.
 * @returns For example "120 MB" or "1.2 GB".
 */
export function formatSize (chars: number): string {
    if (chars >= 1e9) return vscode.l10n.t('{size} GB', { size: oneDecimalBelowTen(chars / 1e9) })
    if (chars >= 1e6) return vscode.l10n.t('{size} MB', { size: oneDecimalBelowTen(chars / 1e6) })
    if (chars >= 1e3) return vscode.l10n.t('{size} KB', { size: oneDecimalBelowTen(chars / 1e3) })
    return vscode.l10n.t('{count} characters', { count: chars })
}

/**
 * A row count in short form for progress text, e.g. "950", "12.5K", "2.0M".
 * @param n - The count.
 * @returns The short form. M and K refer to a million and thousand rows respectively.
 */
export function formatShortCount (n: number): string {
    if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
    if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`
    return String(n)
}

function oneDecimalBelowTen (value: number): string {
    return value < 10 ? value.toFixed(1) : String(Math.round(value))
}

/** Title of the progress notification for a copy that takes long enough to show one. */
export function copyingMessage (summary: CopySummary): string {
    return vscode.l10n.t({
        message: 'Copying {selection}',
        args: { selection: summary.description },
        comment: '{selection} describes the selected cells, for example "row 3 column 3 to row 12 column 5".'
    })
}

/** Progress title when a new copy replaced a running one, so the user knows the first copy was dropped. */
export function replacedMessage (summary: CopySummary): string {
    return vscode.l10n.t({
        message: 'Previous copy cancelled. Copying {selection}',
        args: { selection: summary.description },
        comment: '{selection} describes the selected cells, for example "row 3 column 3 to row 12 column 5".'
    })
}

/** Result of a small copy, read aloud through the grid's live region because no notification is shown. */
export function copiedAnnouncement (summary: CopySummary): string {
    if (summary.entire) return vscode.l10n.t({ message: 'Copied {selection}', args: { selection: summary.description }, comment: '{selection} is "entire table" or "entire array".' })
    if (summary.rows === 1 && summary.cols === 1) return vscode.l10n.t('Copied 1 cell')
    if (summary.rows === 1) return vscode.l10n.t('Copied 1 row and {cols} columns', { cols: summary.cols })
    if (summary.cols === 1) return vscode.l10n.t('Copied {rows} rows and 1 column', { rows: summary.rows })
    return vscode.l10n.t('Copied {rows} rows and {cols} columns', { rows: summary.rows, cols: summary.cols })
}

/** Result of a copy that showed progress, shown in a notification that replaces the progress one. */
export function copiedNotification (summary: CopySummary): string {
    if (summary.entire) return vscode.l10n.t({ message: 'Copied {selection} to clipboard', args: { selection: summary.description }, comment: '{selection} is "entire table" or "entire array".' })
    if (summary.rows === 1 && summary.cols === 1) return vscode.l10n.t('Copied 1 cell to clipboard')
    if (summary.rows === 1) return vscode.l10n.t('Copied 1 row and {cols} columns to clipboard', { cols: summary.cols })
    if (summary.cols === 1) return vscode.l10n.t('Copied {rows} rows and 1 column to clipboard', { rows: summary.rows })
    return vscode.l10n.t('Copied {rows} rows and {cols} columns to clipboard', { rows: summary.rows, cols: summary.cols })
}

/**
 * Error shown when MATLAB or the clipboard couldn't produce the copy. The reason often ends in a period;
 * it is dropped so the sentence doesn't read "grid.. Clipboard".
 */
export function copyFailedMessage (reason: string): string {
    return vscode.l10n.t({
        message: 'Copy failed: {reason}. Clipboard unchanged.',
        args: { reason: reason.replace(/\.+$/, '') },
        comment: '{reason} comes from MATLAB or the system clipboard and is not translated by this extension.'
    })
}

/**
 * Error shown when the copied text grew past the size limit while it was being fetched, because the
 * size estimate was too low.
 * @param maxChars - The limit the copy passed.
 */
export function overLimitMessage (maxChars: number): string {
    return vscode.l10n.t('Copy failed: too large (over {size}). Clipboard unchanged.', { size: formatSize(maxChars) })
}

/** Error shown when a copy is refused for its size. It points to Copy as Expression, which works at any size. */
export function tooLargeMessage (chars: number): string {
    return vscode.l10n.t('Too large to copy (about {size}). Use Copy as Expression.', { size: formatSize(chars) })
}

/** Confirms Copy as Expression, naming the expression so the user knows what will paste. */
export function copiedExpressionMessage (expression: string): string {
    return vscode.l10n.t('Copied expression {expression}', { expression })
}

/**
 * Progress notification detail, e.g. "About 120 MB… 42% (2.0M of 4.8M rows)". The size is the estimate; the
 * rows are exact.
 * @param chars - Estimated size of the copy.
 * @param rowsDone - Selected rows copied so far.
 * @param totalRows - Selected rows in the copy.
 */
export function progressMessage (chars: number, rowsDone: number, totalRows: number): string {
    const percent = totalRows > 0 ? Math.floor((rowsDone / totalRows) * 100) : 0
    return vscode.l10n.t('About {size}… {percent}% ({rowsDone} of {totalRows} rows)', {
        size: formatSize(chars),
        percent,
        rowsDone: formatShortCount(rowsDone),
        totalRows: formatShortCount(totalRows)
    })
}
