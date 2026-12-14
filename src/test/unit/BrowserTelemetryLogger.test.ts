// Copyright 2026 The MathWorks, Inc.

import * as assert from 'assert'
import { suite, test, setup, teardown } from 'mocha'
import * as vscode from './mocks/vscode'
import BrowserTelemetryLogger from '../../services/telemetry/BrowserTelemetryLogger'

// Mock browser fetch — capture calls without hitting the network.
const fetchCalls: Array<{ url: unknown, init: any }> = []
const fetchStub: typeof globalThis.fetch = (url, init) => {
    fetchCalls.push({ url, init })
    return Promise.resolve({ ok: true } as Response)
}

// Wait for the fetch promise inside sendEvent to settle.
async function flushMicrotasks (): Promise<void> {
    await new Promise(resolve => setImmediate(resolve))
}

const EXTENSION_VERSION = '1.2.3'

suite('BrowserTelemetryLogger', () => {
    const event = { eventKey: 'ML_VS_CODE_SOME_EVENT', data: { os_platform: 'web' } }
    let logger: BrowserTelemetryLogger
    let originalFetch: typeof globalThis.fetch
    let originalState: typeof vscode._state

    setup(() => {
        originalState = { ...vscode._state }
        vscode._state.isTelemetryEnabled = true
        vscode._state.sessionId = 'test-session-id'
        vscode._state.telemetrySetting = true
        fetchCalls.length = 0

        originalFetch = globalThis.fetch
        globalThis.fetch = fetchStub
        logger = new BrowserTelemetryLogger(EXTENSION_VERSION)
    })

    teardown(() => {
        globalThis.fetch = originalFetch
        Object.assign(vscode._state, originalState)
    })

    test('does not send when VS Code telemetry is disabled', async () => {
        vscode._state.isTelemetryEnabled = false

        logger.logEvent(event)
        await flushMicrotasks()

        assert.strictEqual(fetchCalls.length, 0)
    })

    test('does not send when MATLAB telemetry is disabled', async () => {
        vscode._state.telemetrySetting = false

        logger.logEvent(event)
        await flushMicrotasks()

        assert.strictEqual(fetchCalls.length, 0)
    })

    test('sends the event when both telemetry settings are enabled', async () => {
        logger.logEvent(event)
        await flushMicrotasks()

        assert.strictEqual(fetchCalls.length, 1)
        const entry = JSON.parse(fetchCalls[0].init.body).Event[0]
        assert.strictEqual(entry.eventKey, event.eventKey)
        assert.deepStrictEqual(JSON.parse(entry.eventData).logDDUXData.keyValues, event.data)
    })
})
