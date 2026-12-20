// Copyright 2026 The MathWorks, Inc.

import { LabelInfo } from '../types'

/** Labels indexed by 0-based position in the whole variable. Positions whose page hasn't loaded are undefined. */
export type PositionLabels = ReadonlyArray<LabelInfo | undefined>

/**
 * Stores one page's labels at their positions in the whole variable. MATLAB sends only the labels
 * of the requested page, each with its 1-based position as its id, so page labels must not replace
 * the labels already loaded for other pages.
 * @param target - Labels loaded so far, indexed by 0-based position; updated in place.
 * @param page - The labels of one page, in order.
 * @param pageStart - 0-based position of the page's first label, used for a label whose id is not a position.
 */
export function mergePageLabels (target: Array<LabelInfo | undefined>, page: readonly LabelInfo[] | undefined, pageStart: number): void {
    if (page == null) return
    page.forEach((label, i) => {
        const fromId = Number(label.id) - 1
        const position = Number.isInteger(fromId) && fromId >= 0 ? fromId : pageStart + i
        target[position] = label
    })
}

/**
 * The text shown for a position: its label when loaded, otherwise its 1-based index.
 * @param labels - Labels indexed by 0-based position.
 * @param position - 0-based position.
 * @returns The label name or the 1-based index.
 */
export function labelAt (labels: PositionLabels, position: number): string {
    return labels[position]?.name ?? String(position + 1)
}
