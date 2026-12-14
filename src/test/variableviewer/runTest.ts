// Copyright 2026 The MathWorks, Inc.

// Test runner that bootstraps a jsdom environment for Variable Viewer tests.
// Mocks the vscode module, browser globals, and VS Code webview API so that
// both extension-side and webview-side code can be tested in Node.js.

import * as path from 'path'
import { JSDOM } from 'jsdom'
import * as Mocha from 'mocha'
import * as glob from 'glob'
import mock = require('mock-require')
import { mockL10n } from '../helpers/mockL10n'

// ── Mock vscode module ──────────────────────────────────────────
// Must be registered before any imports that depend on it.
// Individual tests override specific APIs via sinon stubs.
mock('vscode', {
    window: {
        onDidChangeActiveColorTheme: () => ({ dispose: () => {} }),
        createWebviewPanel: () => ({
            webview: {
                html: '',
                postMessage: () => Promise.resolve(true),
                onDidReceiveMessage: () => ({ dispose: () => {} })
            },
            title: '',
            reveal: () => {},
            onDidDispose: () => {},
            dispose: () => {}
        }),
        showInformationMessage: () => Promise.resolve(undefined),
        showWarningMessage: () => Promise.resolve(undefined),
        showErrorMessage: () => Promise.resolve(undefined),
        withProgress: (_options: unknown, task: (progress: unknown, token: unknown) => Promise<void>) =>
            task({ report: () => {} }, { onCancellationRequested: () => ({ dispose: () => {} }) })
    },
    ProgressLocation: { Notification: 15 },
    workspace: {
        onDidChangeConfiguration: () => ({ dispose: () => {} }),
        getConfiguration: () => ({
            get: (_key: string, defaultValue: unknown) => defaultValue
        })
    },
    commands: {
        registerCommand: () => ({ dispose: () => {} }),
        executeCommand: () => Promise.resolve()
    },
    // The host writes the clipboard for the Variable Viewer (copyToClipboard); tests stub writeText
    env: {
        clipboard: { writeText: () => Promise.resolve() },
        language: 'en'
    },
    Uri: {
        joinPath: (...args: unknown[]) => ({ toString: () => args.join('/') })
    },
    l10n: mockL10n,
    ViewColumn: { Active: 1 },
    Disposable: class {
        private _callOnDispose: (() => void) | undefined
        constructor (callOnDispose?: () => void) { this._callOnDispose = callOnDispose }
        dispose (): void { this._callOnDispose?.() }
    }
})

// ── Browser globals via jsdom ───────────────────────────────────
// Provides document, window, HTMLElement, and event constructors
// needed by webview.ts DOM operations.

interface BrowserGlobal {
    window: unknown
    document: Document
    customElements: CustomElementRegistry
    HTMLElement: typeof HTMLElement
}

declare const global: BrowserGlobal

const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', {
    url: 'http://localhost',
    pretendToBeVisual: true
})

;(global as unknown as BrowserGlobal).window = dom.window
;(global as unknown as BrowserGlobal).document = dom.window.document
;(global as unknown as BrowserGlobal).customElements = dom.window.customElements
;(global as unknown as BrowserGlobal).HTMLElement = dom.window.HTMLElement
;(global as unknown as Record<string, unknown>).MouseEvent = dom.window.MouseEvent
;(global as unknown as Record<string, unknown>).KeyboardEvent = dom.window.KeyboardEvent
;(global as unknown as Record<string, unknown>).Event = dom.window.Event
;(global as unknown as Record<string, unknown>).MessageEvent = dom.window.MessageEvent

// Mock acquireVsCodeApi — production code calls this to get the postMessage API
;(global as unknown as Record<string, unknown>).acquireVsCodeApi = () => ({
    postMessage: () => {}
})

// CSS.escape is not implemented in jsdom — provide a basic polyfill
if (typeof (global as unknown as Record<string, unknown>).CSS === 'undefined') {
    (global as unknown as Record<string, unknown>).CSS = {}
}
(global as unknown as Record<string, { escape: (s: string) => string }>).CSS.escape =
    (s: string) => s.replace(/([^\w-])/g, '\\$1')

// PointerEvent is not implemented in jsdom 26 — a MouseEvent subclass carrying the pointer fields the
// grid reads. MouseEvent already provides button, buttons, clientX/Y and the modifier keys.
class PointerEventStandIn extends dom.window.MouseEvent {
    readonly pointerId: number
    readonly pointerType: string

    constructor (type: string, init: PointerEventInit) {
        super(type, init)
        this.pointerId = init.pointerId ?? 1
        this.pointerType = init.pointerType ?? 'mouse'
    }
}
(global as unknown as Record<string, unknown>).PointerEvent = PointerEventStandIn
;(dom.window as unknown as Record<string, unknown>).PointerEvent = PointerEventStandIn

// Pointer capture is not implemented in jsdom — record the captured pointer ids per element. Releasing a
// captured pointer fires lostpointercapture, as browsers do, so drag sessions see the same event order.
const capturedPointers = new WeakMap<Element, Set<number>>()
const elementPrototype = dom.window.Element.prototype
elementPrototype.setPointerCapture = function (this: Element, pointerId: number): void {
    const ids = capturedPointers.get(this) ?? new Set<number>()
    ids.add(pointerId)
    capturedPointers.set(this, ids)
}
elementPrototype.hasPointerCapture = function (this: Element, pointerId: number): boolean {
    return capturedPointers.get(this)?.has(pointerId) ?? false
}
elementPrototype.releasePointerCapture = function (this: Element, pointerId: number): void {
    const ids = capturedPointers.get(this)
    if (ids == null || !ids.has(pointerId)) return
    ids.delete(pointerId)
    this.dispatchEvent(new PointerEventStandIn('lostpointercapture', { pointerId }))
}

// requestAnimationFrame / cancelAnimationFrame are not available in Node.js
;(global as unknown as Record<string, unknown>).requestAnimationFrame = (callback: FrameRequestCallback) => {
    return setTimeout(callback, 16)
}
;(global as unknown as Record<string, unknown>).cancelAnimationFrame = (id: number) => {
    clearTimeout(id)
}

// ResizeObserver is not available in jsdom — provide a no-op polyfill
;(global as unknown as Record<string, unknown>).ResizeObserver = class {
    observe (): void {}
    unobserve (): void {}
    disconnect (): void {}
}

// scrollIntoView is not implemented in jsdom — provide a no-op
;(dom.window as any).HTMLElement.prototype.scrollIntoView = function () {}

// ── Run Mocha ───────────────────────────────────────────────────

async function runTests (): Promise<void> {
    const mocha = new Mocha({
        ui: 'tdd',
        reporter: 'spec'
    })

    // Discover all test files recursively under this directory
    const testRoot = path.resolve(__dirname, '**', '*.test.js').split(path.sep).join('/')
    const testFiles = glob.sync(testRoot)
    testFiles.forEach((file: string) => mocha.addFile(file))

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
