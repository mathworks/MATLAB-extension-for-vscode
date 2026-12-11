// Copyright 2026 The MathWorks, Inc.

// Unit tests for copy message text: notification titles, results, errors and progress. Messages are read aloud, so
// singular and plural forms and the "entire" wording are checked as exact strings.

import { expect } from 'chai'
import { CopySummary } from '../../variableviewer/copy/CopyTypes'
import {
    copiedAnnouncement, copiedNotification, copyFailedMessage, copyingMessage, formatSize,
    formatShortCount, progressMessage, replacedMessage, tooLargeMessage
} from '../../variableviewer/copy/CopyMessages'

function summary (rows: number, cols: number, entire: boolean, kind: CopySummary['kind'], description: string): CopySummary {
    return { rows, cols, entire, kind, description }
}

suite('CopyMessages', () => {
    test('copied: plural rows and columns', () => {
        expect(copiedAnnouncement(summary(10, 3, false, 'array', ''))).to.equal('Copied 10 rows and 3 columns')
    })

    test('copied: singular row and column', () => {
        expect(copiedAnnouncement(summary(1, 4, false, 'array', ''))).to.equal('Copied 1 row and 4 columns')
        expect(copiedAnnouncement(summary(5, 1, false, 'array', ''))).to.equal('Copied 5 rows and 1 column')
    })

    test('copied: a single cell says "1 cell", not "1 row and 1 column"', () => {
        expect(copiedAnnouncement(summary(1, 1, false, 'array', 'row 3 column 2'))).to.equal('Copied 1 cell')
    })

    test('copied: the whole variable uses its description, which says table or array', () => {
        expect(copiedAnnouncement(summary(8, 4, true, 'table', 'entire table'))).to.equal('Copied entire table')
    })

    test('a notification adds "to clipboard"; the live region does not, to stay short', () => {
        expect(copiedNotification(summary(10, 3, false, 'array', ''))).to.equal('Copied 10 rows and 3 columns to clipboard')
    })

    test('starting and replacing name the selection', () => {
        const s = summary(10, 3, false, 'array', 'row 3 column 3 to row 12 column 5')
        expect(copyingMessage(s)).to.equal('Copying row 3 column 3 to row 12 column 5')
        expect(replacedMessage(s)).to.equal('Previous copy cancelled. Copying row 3 column 3 to row 12 column 5')
    })

    test('too large gives an approximate size and points to Copy as Expression', () => {
        expect(tooLargeMessage(1_200_000_000)).to.equal('Too large to copy (about 1.2 GB). Use Copy as Expression.')
    })

    test('a failure reason ending in a period is not doubled, since MATLAB messages often end with one', () => {
        expect(copyFailedMessage('Requested page starts outside array bounds.')).to.equal('Copy failed: Requested page starts outside array bounds. Clipboard unchanged.')
        expect(copyFailedMessage('MATLAB is not connected')).to.equal('Copy failed: MATLAB is not connected. Clipboard unchanged.')
    })

    test('sizes use decimal units matching the thresholds, with one decimal below 10', () => {
        expect(formatSize(120_000_000)).to.equal('120 MB')
        expect(formatSize(1_500_000)).to.equal('1.5 MB')
        expect(formatSize(2_000)).to.equal('2.0 KB')
        expect(formatSize(500)).to.equal('500 characters')
    })

    test('progress shows size, whole percent and exact rows in short form', () => {
        expect(progressMessage(120_000_000, 2_016_000, 4_800_000)).to.equal('About 120 MB… 42% (2.0M of 4.8M rows)')
    })

    test('short counts stay exact below a thousand', () => {
        expect(formatShortCount(950)).to.equal('950')
        expect(formatShortCount(12_500)).to.equal('12.5K')
    })
})
