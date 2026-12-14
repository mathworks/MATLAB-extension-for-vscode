// Copyright 2026 The MathWorks, Inc.

// This module runs in the webview bundle only. Keep it free of extension-host
// imports such as 'vscode'.

import * as l10n from '@vscode/l10n'

let configured = false

/**
 * Configures @vscode/l10n from the localization bundle embedded in the webview HTML.
 * Must run before webview code calls l10n.t(...).
 * This is often before the webview's `init()`.
 */
export function configureWebviewLocalization (): void {
    if (configured) {
        return
    }

    configured = true
    const raw = document.getElementById('vscode-l10n-bundle')?.textContent

    try {
        const contents = (raw == null || raw === '') ? {} : JSON.parse(raw)
        l10n.config({ contents })
    } catch {
        l10n.config({ contents: {} })
    }
}
