// Copyright 2026 The MathWorks, Inc.

// Shared by the webview and the extension host bundles: must not import vscode or Node modules. The line
// ending is passed in, because only the extension host knows the platform's.

import { cellDisplayText } from './CellText'
import { CopySerializer } from './CopyTypes'

const FIELD_SEPARATOR = '\t'

/** Line-ending length assumed when measuring in the webview, which doesn't know the platform: CRLF, the longer one. */
export const WORST_CASE_EOL_LENGTH = 2

/**
 * One clipboard field. Quoted only where Excel's paste parser would otherwise split or swallow it: a tab,
 * a line break, or a leading quote. Everything else stays exactly as shown, so text editors get the
 * literal text.
 * @param raw - The cell string received from MATLAB.
 * @returns The field as written to the clipboard.
 */
export function tsvField (raw: string): string {
    const text = cellDisplayText(raw)
    const needsQuotes = text.startsWith('"') || text.includes('\t') || text.includes('\n') || text.includes('\r')
    return needsQuotes ? `"${text.replace(/"/g, '""')}"` : text
}

/**
 * Exact length of the text a set of rows serializes to, without building it, so the criteria check can
 * compare the instant path against the 1 MB threshold.
 * @param rows - Rows of cell strings.
 * @param eolLength - Length of the line ending that will be used.
 * @returns The number of characters the serialized text will have.
 */
export function measureTsv (rows: ReadonlyArray<readonly string[]>, eolLength: number): number {
    let total = rows.length > 0 ? (rows.length - 1) * eolLength : 0
    for (const row of rows) {
        total += row.length > 0 ? row.length - 1 : 0
        for (const cell of row) total += tsvField(cell).length
    }
    return total
}

/**
 * Tab-separated text, one line per row, with no line break after the last row: a single row pastes as
 * one line, a single cell as just its text. Bands are kept as separate strings and joined once,
 * which avoids the temporary copies that growing one large string would make.
 */
export class TsvSerializer implements CopySerializer {
    private readonly bands: string[] = []
    private chars: number = 0

    /** @param eol - Line ending between rows: CRLF on Windows, LF elsewhere. */
    constructor (private readonly eol: string) {}

    get length (): number {
        return this.chars
    }

    appendRows (rows: ReadonlyArray<readonly string[]>): void {
        if (rows.length === 0) return
        const lines: string[] = new Array<string>(rows.length)
        for (let i = 0; i < rows.length; i++) {
            lines[i] = rows[i].map(tsvField).join(FIELD_SEPARATOR)
        }
        const band = (this.bands.length > 0 ? this.eol : '') + lines.join(this.eol)
        this.bands.push(band)
        this.chars += band.length
    }

    finish (): string {
        return this.bands.join('')
    }
}
