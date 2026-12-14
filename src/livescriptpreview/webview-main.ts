// Copyright 2026 The MathWorks, Inc.

// Thin webpack entry point that separates the production bootstrap from the testable module.
// Tests import webview.ts directly and inject a mock API via init().

import { init } from './webview'
import { WebviewToExt } from './types'
import { configureWebviewLocalization } from '../webview/configureL10n'

declare function acquireVsCodeApi (): { postMessage: (msg: WebviewToExt) => void }

// Before init(), so the first l10n.t(...) call already sees the bundle.
configureWebviewLocalization()
const api = acquireVsCodeApi()
init(api)
// Only once listening, so the extension's reply cannot arrive before the listener does.
api.postMessage({ type: 'ready' })
