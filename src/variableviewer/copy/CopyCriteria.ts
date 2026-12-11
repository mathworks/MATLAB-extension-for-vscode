// Copyright 2026 The MathWorks, Inc.

// Shared by the webview and the extension host bundles: must not import vscode or Node modules.

import { CopyProgressMode, MatlabAvailability } from './CopyTypes'

/** At or above this many characters a copy shows progress at once; below it, it can be instant. */
export const PROGRESS_CHARS = 1_000_000

/**
 * Above this many characters a copy is refused before anything is fetched. It is set by memory and
 * time, not by V8's string limit (2^29 − 24, about 536.9 million): the extension host briefly holds
 * about twice the text (bands plus the joined string), the clipboard write copies it again across
 * processes, and at the slice rate a copy this size already takes about a minute. Larger selections
 * are offered Copy as Expression instead.
 */
export const MAX_COPY_CHARS = 100_000_000

/** A small copy fetched from MATLAB shows progress only if it takes longer than this, so quick copies stay silent. */
export const PROGRESS_DELAY_MS = 1000

/** What the criteria check needs to know about a copy. */
export interface CopyCriteriaInput {
    /** Selected rows × selected columns. */
    readonly cells: number
    /** Every selected cell is loaded in the grid. */
    readonly fullyCached: boolean
    /** Exact length if fully cached, otherwise the estimate. */
    readonly chars: number
    readonly matlab: MatlabAvailability
}

/** What a copy will do. */
export type CopyPath =
    | { readonly kind: 'nothing' }
    | { readonly kind: 'tooLarge' }
    | { readonly kind: 'instant' }
    | { readonly kind: 'unavailable' }
    | { readonly kind: 'sliced', readonly progress: CopyProgressMode }

/**
 * The one decision between nothing, refusing, instant copy and a sliced copy.
 * Rules are applied in order and the first match wins. No other code compares
 * the thresholds, so this table is the whole story.
 * @param input - The facts about the copy.
 * @returns The path the copy takes.
 */
export function chooseCopyPath (input: CopyCriteriaInput): CopyPath {
    if (input.cells === 0) return { kind: 'nothing' }
    // First, so no later rule starts work that is certain to fail
    if (input.chars > MAX_COPY_CHARS) return { kind: 'tooLarge' }
    // Loaded text needs no MATLAB, so this works while MATLAB is busy or disconnected
    if (input.fullyCached && input.chars < PROGRESS_CHARS) return { kind: 'instant' }
    if (input.matlab === 'disconnected') return { kind: 'unavailable' }
    if (input.chars < PROGRESS_CHARS) return { kind: 'sliced', progress: 'afterDelay' }
    return { kind: 'sliced', progress: 'immediate' }
}
