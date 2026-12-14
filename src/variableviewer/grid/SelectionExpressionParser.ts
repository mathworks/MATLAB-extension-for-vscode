// Copyright 2026 The MathWorks, Inc.

import { AxisSpec, Interval } from './AxisSelection'

/**
 * Most separate ranges one axis of an expression may hold. A stepped range such as 1:2:1e6 would
 * otherwise create half a million ranges, which the model, the saved state and the status bar would
 * all have to carry.
 */
export const MAX_EXPRESSION_INTERVALS = 10000

/** Which axis a position belongs to, so an out-of-range message can name it. */
export type ParseAxis = 'row' | 'column'

/**
 * Why an expression was rejected. Codes, not text: the parser also runs in the webview, which can't use
 * vscode.l10n, so the host words each code in the user's language (SelectionExpressionMessages.ts).
 */
export type ParseError =
    | { readonly code: 'needTwoIndices' }
    | { readonly code: 'wrongVariable', readonly typedName: string }
    | { readonly code: 'notPositions' }
    | { readonly code: 'zeroStep' }
    | { readonly code: 'emptyRange', readonly start: number, readonly end: number }
    | { readonly code: 'notWholeNumber', readonly length: number }
    | { readonly code: 'outside', readonly axis: ParseAxis, readonly value: number, readonly length: number }
    | { readonly code: 'tooManyRanges', readonly limit: number }

interface Failure {
    readonly ok: false
    readonly error: ParseError
}

export type ParseResult =
    | { readonly ok: true, readonly rows: AxisSpec, readonly cols: AxisSpec }
    | Failure

/** One subscript's result: the axis, or why it was rejected. */
type AxisResult =
    | { readonly ok: true, readonly spec: AxisSpec }
    | Failure

/**
 * Parses a typed MATLAB index expression for select by index: two subscripts,
 * rows then columns, each `:`, `n`, `a:b`, `a:step:b`, `end` / `end-k`, or a bracketed list of these.
 * The `x(…)` wrapper is optional; if present its name must be the variable's.
 *
 * It is parsed here, never evaluated in MATLAB, so typing in the box can't run code. Positions
 * outside the variable are an error rather than silently clipped. Each error carries the values its
 * message needs to name the variable and the limit, so the message says how to fix the input
 * (WCAG 3.3.1, 3.3.3).
 * @param text - What the user typed.
 * @param varName - The variable the expression must refer to.
 * @param numRows - Rows in the variable now.
 * @param numCols - Columns in the variable now.
 * @returns The two axes, or why the expression was rejected.
 */
export function parseSelectionExpression (text: string, varName: string, numRows: number, numCols: number): ParseResult {
    const unwrapped = unwrap(text.trim(), varName)
    if (!unwrapped.ok) return unwrapped

    const subscripts = splitTopLevel(unwrapped.inner)
    if (subscripts.length !== 2) {
        return { ok: false, error: { code: 'needTwoIndices' } }
    }

    const rows = parseAxis(subscripts[0], numRows, 'row')
    if (!rows.ok) return rows
    const cols = parseAxis(subscripts[1], numCols, 'column')
    if (!cols.ok) return cols
    return { ok: true, rows: rows.spec, cols: cols.spec }
}

/** Strips an optional `name(…)` wrapper, checking the name. */
function unwrap (text: string, varName: string): { readonly ok: true, readonly inner: string } | Failure {
    const match = /^([A-Za-z]\w*)\s*\(([\s\S]*)\)$/.exec(text)
    if (match == null) return { ok: true, inner: text }
    if (match[1] !== varName) {
        return { ok: false, error: { code: 'wrongVariable', typedName: match[1] } }
    }
    return { ok: true, inner: match[2] }
}

/** Splits on commas that are not inside brackets. */
function splitTopLevel (inner: string): string[] {
    const parts: string[] = []
    let depth = 0
    let current = ''
    for (const ch of inner) {
        if (ch === '[') depth++
        if (ch === ']') depth--
        if (ch === ',' && depth === 0) {
            parts.push(current)
            current = ''
        } else {
            current += ch
        }
    }
    parts.push(current)
    return parts.map(p => p.trim())
}

function parseAxis (subscript: string, length: number, axis: ParseAxis): AxisResult {
    if (subscript === ':') return { ok: true, spec: { kind: 'all' } }

    const isList = subscript.startsWith('[') && subscript.endsWith(']')
    const body = normalizeSpaces(isList ? subscript.slice(1, -1) : subscript)
    const items = isList ? body.split(/[\s,]+/).filter(item => item !== '') : [body]
    if (items.length === 0 || (!isList && /\s/.test(body))) return notPositions()

    const intervals: Interval[] = []
    for (const item of items) {
        const parsed = parseItem(item, length, axis)
        if (!parsed.ok) return parsed
        for (const interval of parsed.intervals) intervals.push(interval)
        if (intervals.length > MAX_EXPRESSION_INTERVALS) return tooManyRanges()
    }

    const merged = mergeIntervals(intervals)
    if (merged.length > MAX_EXPRESSION_INTERVALS) return tooManyRanges()
    return { ok: true, spec: { kind: 'intervals', intervals: merged } }
}

/** Removes spaces around `:` and `-`, so `end - 1` and `1 : 5` read as one item. */
function normalizeSpaces (text: string): string {
    return text.trim().replace(/\s*([:-])\s*/g, '$1')
}

/** `n`, `a:b` or `a:step:b`, as intervals. */
function parseItem (item: string, length: number, axis: ParseAxis): { readonly ok: true, readonly intervals: readonly Interval[] } | Failure {
    const parts = item.split(':')
    if (parts.length < 1 || parts.length > 3 || parts.some(p => p === '')) return notPositions()

    // Only the first and last parts are positions; the middle of a:step:b is a step and may be negative
    const first = parseValue(parts[0], length, axis)
    if (!first.ok) return first
    if (parts.length === 1) return { ok: true, intervals: [{ start: first.value, end: first.value }] }
    const last = parseValue(parts[parts.length - 1], length, axis)
    if (!last.ok) return last

    const start = first.value
    const end = last.value
    const step = parts.length === 3 ? stepOf(parts[1]) : 1
    if (step == null) return notPositions()
    if (step === 0) return { ok: false, error: { code: 'zeroStep' } }
    if ((step > 0 && start > end) || (step < 0 && start < end)) {
        return { ok: false, error: { code: 'emptyRange', start, end } }
    }

    const low = Math.min(start, end)
    const high = Math.max(start, end)
    if (Math.abs(step) === 1) return { ok: true, intervals: [{ start: low, end: high }] }

    const count = Math.floor((high - low) / Math.abs(step)) + 1
    if (count > MAX_EXPRESSION_INTERVALS) return tooManyRanges()
    const intervals: Interval[] = []
    for (let i = 0; i < count; i++) {
        const position = start + i * step
        intervals.push({ start: position, end: position })
    }
    return { ok: true, intervals }
}

/** A position: a whole number, `end` or `end-k`, between 1 and the axis length. */
function parseValue (token: string, length: number, axis: ParseAxis): { readonly ok: true, readonly value: number } | Failure {
    let value: number
    const endMatch = /^end(?:-(\d+))?$/.exec(token)
    if (endMatch != null) {
        value = length - (endMatch[1] != null ? Number(endMatch[1]) : 0)
    } else if (/^-?\d*\.?\d+(e[+-]?\d+)?$/i.test(token)) {
        // MATLAB numbers such as 1e3 are fine as long as they are whole
        value = Number(token)
        if (!Number.isInteger(value)) return wholeNumber(length)
    } else {
        return notPositions()
    }
    if (value < 1) return wholeNumber(length)
    if (value > length) {
        return { ok: false, error: { code: 'outside', axis, value, length } }
    }
    return { ok: true, value }
}

/** The middle part of `a:step:b`, which may be negative and is not a position. */
function stepOf (token: string): number | null {
    if (!/^-?\d*\.?\d+(e[+-]?\d+)?$/i.test(token)) return null
    const step = Number(token)
    return Number.isInteger(step) ? step : null
}

function mergeIntervals (intervals: readonly Interval[]): Interval[] {
    const sorted = [...intervals].sort((a, b) => a.start - b.start)
    const merged: Interval[] = []
    for (const interval of sorted) {
        const last = merged[merged.length - 1]
        if (last != null && interval.start <= last.end + 1) {
            merged[merged.length - 1] = { start: last.start, end: Math.max(last.end, interval.end) }
        } else {
            merged.push(interval)
        }
    }
    return merged
}

function wholeNumber (length: number): Failure {
    return { ok: false, error: { code: 'notWholeNumber', length } }
}

function notPositions (): Failure {
    return { ok: false, error: { code: 'notPositions' } }
}

function tooManyRanges (): Failure {
    return { ok: false, error: { code: 'tooManyRanges', limit: MAX_EXPRESSION_INTERVALS } }
}
