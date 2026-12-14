// Copyright 2026 The MathWorks, Inc.

/** How long to wait for something to happen, or to confirm that it does not. */
export const WAIT_TIMEOUT_MS = 10000

export function assert (condition: boolean, message: string): asserts condition {
    if (!condition) throw new Error(message)
}

export async function waitFor (condition: () => boolean | Promise<boolean>, message: string): Promise<void> {
    const deadline = Date.now() + WAIT_TIMEOUT_MS
    while (!await condition()) {
        assert(Date.now() < deadline, message)
        await new Promise(resolve => setTimeout(resolve, 100))
    }
}

/**
 * Assert that a condition holds for the whole of WAIT_TIMEOUT_MS. Use it to check
 * that something does not happen: a single check could run before a late change.
 */
export async function assertStays (condition: () => boolean | Promise<boolean>, message: string): Promise<void> {
    const deadline = Date.now() + WAIT_TIMEOUT_MS
    do {
        assert(await condition(), message)
        await new Promise(resolve => setTimeout(resolve, 100))
    } while (Date.now() < deadline)
}
