// Copyright 2026 The MathWorks, Inc.

import * as vscode from 'vscode'

/**
 * Escapes special HTML characters to prevent XSS in dynamically generated content.
 * @param value - The raw string to escape.
 * @returns The HTML-safe escaped string.
 */
export function escapeHtml (value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

/**
 * Creates a random nonce for a webview's Content-Security-Policy `script-src`.
 *
 * Uses the Web Crypto `getRandomValues`, which VS Code for the Web and current
 * desktop VS Code both provide, rather than Node's `crypto`, which the web does
 * not have. Older desktop hosts (Node 16) have no global `crypto`, so there it
 * falls back to `Math.random`, as VS Code's own webview samples do; the nonce
 * only has to be unguessable by the page's content, which never sees it.
 * @returns A base64 string encoding 16 random bytes.
 */
export function getNonce (): string {
    const bytes = new Uint8Array(16)
    const webCrypto = (globalThis as { crypto?: { getRandomValues?: (array: Uint8Array) => Uint8Array } }).crypto
    if (webCrypto?.getRandomValues != null) {
        webCrypto.getRandomValues(bytes)
    } else {
        for (let i = 0; i < bytes.length; i++) {
            bytes[i] = Math.floor(Math.random() * 256)
        }
    }
    return btoa(String.fromCharCode(...bytes))
}

/**
 * Gets the language locale to put into an <html /> tag for webview templates.
 * @returns The user's locale, for example 'en'.
 * @example <html lang="${getHtmlLang()}">...</html>
 */
export function getHtmlLang (): string {
    return escapeHtml(vscode.env.language)
}

/**
 * Embeds the active VS Code localization bundle for browser-side @vscode/l10n setup.
 * The JSON is kept parseable text content, so only script-breaking characters are escaped.
 * @returns A script tag containing the serialized localization bundle.
 */
export function getL10nBundleScriptTag (): string {
    const l10nBundleJson = JSON.stringify(vscode.l10n.bundle ?? {})
        .replace(/</g, '\\u003C')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029')

    return `<script type="application/json" id="vscode-l10n-bundle">${l10nBundleJson}</script>`
}
