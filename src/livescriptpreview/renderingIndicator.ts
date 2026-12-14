// Copyright 2026 The MathWorks, Inc.

// The "Rendering…" indicator, shared by the extension, which writes it into the
// page shown before a preview's first render, and the webview, which inserts it
// when a later render starts.
//
// Rendering runs on the extension host thread and blocks it, so no timer there
// can decide when to show this. The delay lives in CSS instead: the indicator
// is inserted at once but stays invisible until RENDERING_INDICATOR_DELAY_MS
// has passed, so a fast render replaces the document before it ever appears.

/** The class of the indicator's root element, by which the webview finds and removes it. */
export const RENDERING_INDICATOR_CLASS = 'rendering-indicator'

const RENDERING_INDICATOR_DELAY_MS = 300

/**
 * The indicator's markup, with `label` as its text. The label is passed in because the
 * two sides localize differently: `vscode.l10n` in the extension, `@vscode/l10n` in the
 * webview. Both should pass `t('Rendering…')` so they share one bundle entry.
 */
export function renderingIndicatorHtml (label: string): string {
    return `<div class="${RENDERING_INDICATOR_CLASS}" role="status" aria-live="polite">` +
        `<span class="rendering-spinner"></span>${escapeHtml(label)}</div>`
}

function escapeHtml (text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * The indicator's styles, including the delay before it appears, for the page's `<style>` element.
 * Theme colors come from the variables VS Code defines in every webview.
 */
export const RENDERING_INDICATOR_CSS = `
    .${RENDERING_INDICATOR_CLASS} {
        position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%); z-index: 1000;
        display: flex; align-items: center; gap: 12px; padding: 12px 20px;
        font-family: var(--vscode-font-family); font-size: 16px;
        box-shadow: 0 2px 8px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.3));
        color: var(--vscode-foreground);
        background: var(--vscode-editorWidget-background);
        border: 1px solid var(--vscode-editorWidget-border, transparent);
        border-radius: 4px;
        opacity: 0;
        animation: rendering-indicator-show 0s ${RENDERING_INDICATOR_DELAY_MS}ms forwards;
    }
    .rendering-spinner {
        width: 18px; height: 18px; box-sizing: border-box;
        border: 3px solid var(--vscode-progressBar-background);
        border-right-color: transparent; border-radius: 50%;
        animation: rendering-spinner-turn 0.8s linear infinite;
    }
    @keyframes rendering-indicator-show { to { opacity: 1; } }
    @keyframes rendering-spinner-turn { to { transform: rotate(360deg); } }
`
