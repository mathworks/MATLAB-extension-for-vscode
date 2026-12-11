// Copyright 2026 The MathWorks, Inc.

// Tests for MATLAB connect/disconnect lifecycle handling in WorkspaceBrowserProvider.
// Verifies that state changes trigger the correct HTML updates, startup eval,
// cache clearing, and resolveWebviewView produces appropriate HTML for each state.

import { expect } from 'chai'
import * as sinon from 'sinon'
import WorkspaceBrowserProvider from '../../../workspacebrowser/WorkspaceBrowserProvider'

// ── Helpers ──────────────────────────────────────────────────────

function createProviderComponents (): {
    provider: WorkspaceBrowserProvider
    mvm: {
        getMatlabState: sinon.SinonStub
        getMatlabRelease: sinon.SinonStub
        getReadyPromise: sinon.SinonStub
        feval: sinon.SinonStub
        eval: sinon.SinonStub
        on: sinon.SinonStub
    }
    stateChangedCallback: (oldState: string, newState: string) => void
    promptChangeCallback: (state: string, isIdle: boolean) => void
    sendNotification: sinon.SinonStub
    telemetryLogger: { logEvent: sinon.SinonStub }
} {
    let stateChangedCallback: ((oldState: string, newState: string) => void) | undefined
    let promptChangeCallback: ((state: string, isIdle: boolean) => void) | undefined

    const sendNotification = sinon.stub()
    const onNotification = sinon.stub().returns({ dispose: () => {} })
    const notifier = { sendNotification, onNotification }

    const mvm = {
        getMatlabState: sinon.stub().returns('disconnected'),
        getMatlabRelease: sinon.stub().returns('R2024a'),
        getReadyPromise: sinon.stub().resolves(),
        feval: sinon.stub().resolves({ result: [] }),
        eval: sinon.stub().resolves(),
        on: sinon.stub().callsFake((event: string, cb: (...args: any[]) => void) => {
            if (event === 'stateChanged') {
                stateChangedCallback = cb
            } else if (event === 'promptChange') {
                promptChangeCallback = cb
            }
            return { dispose: () => {} }
        })
    }

    const context = {
        extensionUri: { toString: () => 'test://ext' },
        workspaceState: { get: sinon.stub().returns(undefined), update: sinon.stub().resolves() },
        subscriptions: []
    }

    const telemetryLogger = { logEvent: sinon.stub() }
    const provider = new WorkspaceBrowserProvider(context as any, notifier as any, mvm as any, telemetryLogger as any)

    return { provider, mvm, stateChangedCallback: stateChangedCallback!, promptChangeCallback: promptChangeCallback!, sendNotification, telemetryLogger }
}

function createWebviewView (): { webviewView: any, postMessage: sinon.SinonStub, triggerDispose: () => void } {
    let disposeCallback: (() => void) | undefined
    const postMessage = sinon.stub().resolves(true)
    const webviewView = {
        webview: {
            options: {},
            html: '',
            asWebviewUri: (uri: any) => ({ toString: () => uri?.toString?.() ?? 'test://uri' }),
            onDidReceiveMessage: sinon.stub().returns({ dispose: () => {} }),
            postMessage
        },
        onDidDispose: sinon.stub().callsFake((cb: () => void) => { disposeCallback = cb })
    }
    return { webviewView, postMessage, triggerDispose: () => disposeCallback?.() }
}

suite('WorkspaceBrowserProvider — lifecycle', () => {
    teardown(() => {
        sinon.restore()
    })

    // ── resolveWebviewView ───────────────────────────────────────
    // resolveWebviewView is called by VS Code when the sidebar panel becomes
    // visible. The HTML it generates depends on the current MATLAB connection
    // state. Getting this wrong means users see a blank panel or a confusing
    // error. Each connection state has its own HTML variant.

    suite('resolveWebviewView', () => {
        test('shows disconnected HTML when MATLAB is not connected', () => {
            const { provider } = createProviderComponents()
            const { webviewView } = createWebviewView()

            provider.resolveWebviewView(webviewView, {} as any, { isCancellationRequested: false } as any)

            expect(webviewView.webview.html).to.include('Disconnected')
        })

        test('shows unsupported HTML when MATLAB version is too old', () => {
            const { provider, mvm } = createProviderComponents()
            mvm.getMatlabState.returns('connected')
            mvm.getMatlabRelease.returns('R2022b')
            const { webviewView } = createWebviewView()

            provider.resolveWebviewView(webviewView, {} as any, { isCancellationRequested: false } as any)

            expect(webviewView.webview.html).to.include('R2023a')
            expect(webviewView.webview.html).to.include('or later')
        })

        test('shows full interactive HTML when MATLAB is connected and supported', () => {
            const { provider, mvm } = createProviderComponents()
            mvm.getMatlabState.returns('connected')
            mvm.getMatlabRelease.returns('R2024a')
            const { webviewView } = createWebviewView()

            provider.resolveWebviewView(webviewView, {} as any, { isCancellationRequested: false } as any)

            // Full HTML includes the table structure and bundle script
            expect(webviewView.webview.html).to.include('wsb-table')
            expect(webviewView.webview.html).to.include('bundle.js')
            expect(webviewView.webview.html).to.include('id="vscode-l10n-bundle"')
        })
    })

    // ── Connect/Disconnect ───────────────────────────────────────
    // The provider listens for MVM.Events.stateChanged and handles connect/disconnect
    // internally — extension.ts no longer calls onMatlabConnected/onMatlabDisconnected.
    // On connect: the provider must run the startup eval (which registers the WSB
    // backend in MATLAB) and request the initial workspace size.
    // On disconnect: caches must be cleared and the webview replaced with
    // disconnected HTML so stale data is never shown after reconnection.

    suite('MATLAB state changes', () => {
        test('connect triggers startup eval and GetSize request', () => {
            const { provider, mvm, stateChangedCallback, sendNotification } = createProviderComponents()
            const { webviewView } = createWebviewView()
            provider.resolveWebviewView(webviewView, {} as any, { isCancellationRequested: false } as any)

            mvm.getMatlabState.returns('connected')
            mvm.getMatlabRelease.returns('R2024a')
            sendNotification.resetHistory()

            // Simulate MATLAB connecting
            stateChangedCallback('disconnected', 'connected')

            // Should run the startup command
            expect(mvm.eval.called).to.be.true
            expect(mvm.eval.firstCall.args[0]).to.include('MobileWorkspaceBrowser.startup')

            // Should request workspace size
            const getSizeCall = sendNotification.getCalls().find(
                (c: sinon.SinonSpyCall) => c.args[1]?.type === 'GetSize'
            )
            expect(getSizeCall).to.not.be.undefined
        })

        test('disconnect shows disconnected HTML', () => {
            const { provider, stateChangedCallback } = createProviderComponents()
            const { webviewView } = createWebviewView()
            provider.resolveWebviewView(webviewView, {} as any, { isCancellationRequested: false } as any)

            // Simulate MATLAB disconnecting
            stateChangedCallback('connected', 'disconnected')

            expect(webviewView.webview.html).to.include('Disconnected')
        })

        test('connect with unsupported version shows unsupported HTML', () => {
            const { provider, mvm, stateChangedCallback } = createProviderComponents()
            const { webviewView } = createWebviewView()
            provider.resolveWebviewView(webviewView, {} as any, { isCancellationRequested: false } as any)

            mvm.getMatlabState.returns('connected')
            mvm.getMatlabRelease.returns('R2020a')

            stateChangedCallback('disconnected', 'connected')

            expect(webviewView.webview.html).to.include('R2023a')
        })
    })

    // ── Prompt-Idle Priming ─────────────────────────────────────────
    // The prime workaround only targets R2023a/R2023b where the backend's change
    // listener goes dormant after `clear`. On R2024a+ the eval must be skipped.

    suite('prompt-idle priming', () => {
        const PRIME_CMD = 'workspace__init__2981022=1;clear workspace__init__2981022;'
        let clock: sinon.SinonFakeTimers

        setup(() => {
            clock = sinon.useFakeTimers()
        })

        teardown(() => {
            clock.restore()
        })

        test('fires eval for R2023b on idle', () => {
            const { mvm, stateChangedCallback, promptChangeCallback } = createProviderComponents()
            mvm.getMatlabRelease.returns('R2023b')
            stateChangedCallback('disconnected', 'connected')
            mvm.eval.resetHistory()

            promptChangeCallback('', true)
            clock.tick(300)

            expect(mvm.eval.calledWith(PRIME_CMD, false)).to.be.true
        })

        test('fires eval for R2023a on idle', () => {
            const { mvm, stateChangedCallback, promptChangeCallback } = createProviderComponents()
            mvm.getMatlabRelease.returns('R2023a')
            stateChangedCallback('disconnected', 'connected')
            mvm.eval.resetHistory()

            promptChangeCallback('', true)
            clock.tick(300)

            expect(mvm.eval.calledWith(PRIME_CMD, false)).to.be.true
        })

        test('does NOT fire eval for R2024a on idle', () => {
            const { mvm, stateChangedCallback, promptChangeCallback } = createProviderComponents()
            mvm.getMatlabRelease.returns('R2024a')
            stateChangedCallback('disconnected', 'connected')
            mvm.eval.resetHistory()

            promptChangeCallback('', true)
            clock.tick(300)

            const primeCall = mvm.eval.getCalls().find(
                (c: sinon.SinonSpyCall) => c.args[0] === PRIME_CMD
            )
            expect(primeCall).to.be.undefined
        })

        test('does NOT fire eval when release is null', () => {
            const { mvm, stateChangedCallback, promptChangeCallback } = createProviderComponents()
            mvm.getMatlabRelease.returns(null)
            stateChangedCallback('disconnected', 'connected')
            mvm.eval.resetHistory()

            promptChangeCallback('', true)
            clock.tick(300)

            const primeCall = mvm.eval.getCalls().find(
                (c: sinon.SinonSpyCall) => c.args[0] === PRIME_CMD
            )
            expect(primeCall).to.be.undefined
        })

        test('does NOT fire eval when not idle', () => {
            const { mvm, stateChangedCallback, promptChangeCallback } = createProviderComponents()
            mvm.getMatlabRelease.returns('R2023b')
            stateChangedCallback('disconnected', 'connected')
            mvm.eval.resetHistory()

            promptChangeCallback('', false)
            clock.tick(300)

            const primeCall = mvm.eval.getCalls().find(
                (c: sinon.SinonSpyCall) => c.args[0] === PRIME_CMD
            )
            expect(primeCall).to.be.undefined
        })
    })
})
