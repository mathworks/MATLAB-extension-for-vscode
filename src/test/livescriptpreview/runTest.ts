// Copyright 2026 The MathWorks, Inc.

// Test runner that bootstraps a jsdom environment for Live Script Preview tests.
// Mirrors the workspace browser runner: mocks browser globals and the VS Code
// webview API so the webview module can be driven in Node.js.

import * as path from 'path'
import { JSDOM, VirtualConsole } from 'jsdom'
import * as Mocha from 'mocha'
import * as glob from 'glob'
import mock = require('mock-require')
import { mockL10n } from '../helpers/mockL10n'

// ── Mock vscode module ──────────────────────────────────────────
// Must be registered before any import that depends on it. Only the surface
// LiveScriptPreviewPanel touches while building its HTML is stubbed; the webview
// module itself never imports vscode.

mock('vscode', {
    Uri: {
        // Mirrors the real joinPath closely enough to assert on: it returns
        // something with a usable path and toString().
        joinPath: (base: { path: string }, ...parts: string[]) => {
            const joined = [base.path, ...parts].join('/')
            return { path: joined, toString: () => joined }
        },
        file: (p: string) => ({ path: p, toString: () => `file://${p}` }),
        parse: (s: string) => ({ path: s, toString: () => s })
    },
    window: {
        createWebviewPanel: () => ({}),
        showWarningMessage: () => Promise.resolve(undefined),
        // The panel subscribes to tab changes on construction.
        tabGroups: {
            all: [],
            onDidChangeTabs: () => ({ dispose: () => undefined }),
            close: () => Promise.resolve(true)
        }
    },
    workspace: {},
    env: { language: 'en' },
    l10n: mockL10n,
    commands: { executeCommand: () => Promise.resolve() },
    ViewColumn: { Active: 1, Beside: 2 },
    ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3 },
    Position: class { constructor (public line: number, public character: number) {} },
    Range: class { constructor (public start: unknown, public end: unknown) {} },
    TextEditorRevealType: { AtTop: 3 },
    Disposable: class {
        disposed = false
        dispose (): void { this.disposed = true }
    }
})

// ── Browser globals via jsdom ───────────────────────────────────

// Tests that assert a link's default action is NOT suppressed make jsdom try to
// follow the href, which it cannot do. That "Not implemented: navigation" error
// is the expected result of the behavior under test, so it is dropped rather
// than printed between passing tests where it reads like a failure. Every other
// console and jsdom message still comes through.
const virtualConsole = new VirtualConsole()
virtualConsole.sendTo(console, { omitJSDOMErrors: true })
virtualConsole.on('jsdomError', (err: Error) => {
    if (!err.message.startsWith('Not implemented: navigation')) {
        console.error(err)
    }
})

const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
    virtualConsole
})

const g = global as unknown as Record<string, unknown>
g.window = dom.window
g.document = dom.window.document
g.HTMLElement = dom.window.HTMLElement
g.MouseEvent = dom.window.MouseEvent
g.Event = dom.window.Event
g.MessageEvent = dom.window.MessageEvent

// jsdom implements no layout engine, so scrollTo is absent and every element
// reports offsetTop/offsetHeight as 0. Tests that exercise scroll positioning
// stub those per element; this records the requested scroll for assertions.
g.scrollRequests = []
dom.window.scrollTo = (opts?: unknown) => {
    (g.scrollRequests as unknown[]).push(opts)
}

// Production code calls this to get the postMessage API. Tests inject their own
// mock through init(), so this only has to exist; anything posted through it
// lands here rather than in a no-op body.
g.strayMessages = []
g.acquireVsCodeApi = () => ({
    postMessage: (msg: unknown) => { (g.strayMessages as unknown[]).push(msg) }
})

// ── Run Mocha ───────────────────────────────────────────────────

async function runTests (): Promise<void> {
    const mocha = new Mocha({ ui: 'tdd', reporter: 'spec' })

    const testRoot = path.resolve(__dirname, '**', '*.test.js').split(path.sep).join('/')
    glob.sync(testRoot).forEach((file: string) => mocha.addFile(file))

    return await new Promise<void>((resolve, reject) => {
        mocha.run((failures: number) => {
            failures > 0 ? reject(new Error(`${failures} tests failed`)) : resolve()
        })
    })
}

runTests().catch((err: unknown) => {
    console.error(err)
    process.exit(1)
})
