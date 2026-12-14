// Copyright 2026 The MathWorks, Inc.

// Unit tests for chooseCopyPath, the one decision between nothing, refusing, instant copy and a sliced
// copy. Written as a table: one case per rule, plus the edges of each threshold and
// the cases where rule order matters.

import { expect } from 'chai'
import { CopyCriteriaInput, CopyPath, MAX_COPY_CHARS, PROGRESS_CHARS, chooseCopyPath } from '../../variableviewer/copy/CopyCriteria'

function input (cells: number, fullyCached: boolean, chars: number, matlab: CopyCriteriaInput['matlab']): CopyCriteriaInput {
    return { cells, fullyCached, chars, matlab }
}

suite('CopyCriteria', () => {
    const cases: ReadonlyArray<{ readonly name: string, readonly input: CopyCriteriaInput, readonly expected: CopyPath }> = [
        {
            name: 'nothing selected copies nothing',
            input: input(0, true, 0, 'idle'),
            expected: { kind: 'nothing' }
        },
        {
            name: 'over the hard limit is refused before anything is fetched',
            input: input(60_000_000, false, MAX_COPY_CHARS + 1, 'idle'),
            expected: { kind: 'tooLarge' }
        },
        {
            name: 'exactly the hard limit is still copied, with progress',
            input: input(60_000_000, false, MAX_COPY_CHARS, 'idle'),
            expected: { kind: 'sliced', progress: 'immediate' }
        },
        {
            name: 'a too-large copy is refused as too large even while disconnected, because that message tells the user what to do',
            input: input(60_000_000, false, MAX_COPY_CHARS + 1, 'disconnected'),
            expected: { kind: 'tooLarge' }
        },
        {
            name: 'a fully loaded small selection is instant',
            input: input(100, true, 900, 'idle'),
            expected: { kind: 'instant' }
        },
        {
            name: 'instant copy needs no MATLAB, so it works while MATLAB is busy',
            input: input(100, true, 900, 'busy'),
            expected: { kind: 'instant' }
        },
        {
            name: 'instant copy works while MATLAB is disconnected',
            input: input(100, true, 900, 'disconnected'),
            expected: { kind: 'instant' }
        },
        {
            name: 'fully loaded at exactly 1 MB is sliced with progress, so the webview never posts large text',
            input: input(60_000, true, PROGRESS_CHARS, 'idle'),
            expected: { kind: 'sliced', progress: 'immediate' }
        },
        {
            name: 'not loaded while disconnected is refused, with Copy as Expression offered',
            input: input(100, false, 900, 'disconnected'),
            expected: { kind: 'unavailable' }
        },
        {
            name: 'small but not loaded is fetched, with progress only after a delay',
            input: input(100, false, 900, 'idle'),
            expected: { kind: 'sliced', progress: 'afterDelay' }
        },
        {
            name: 'MATLAB busy still queues the slices rather than refusing',
            input: input(100, false, 900, 'busy'),
            expected: { kind: 'sliced', progress: 'afterDelay' }
        },
        {
            name: 'just under 1 MB still waits before showing progress',
            input: input(100_000, false, PROGRESS_CHARS - 1, 'idle'),
            expected: { kind: 'sliced', progress: 'afterDelay' }
        },
        {
            name: '1 MB or more shows progress at once',
            input: input(100_000, false, PROGRESS_CHARS, 'idle'),
            expected: { kind: 'sliced', progress: 'immediate' }
        }
    ]

    for (const c of cases) {
        test(c.name, () => {
            expect(chooseCopyPath(c.input)).to.deep.equal(c.expected)
        })
    }
})
