// Copyright 2026 The MathWorks, Inc.

import * as vscode from 'vscode'
import { escapeHtml, getHtmlLang, getL10nBundleScriptTag } from '../utils/webviewUtils'

export const WSB_MINIMUM_RELEASE = 'R2023a'

const WORKSPACE_TITLE = vscode.l10n.t({
    message: 'Workspace',
    comment: 'Title for the MATLAB Workspace panel, which shows variables in the MATLAB workspace.'
})

export function getUnsupportedHtml (): string {
    const heading = vscode.l10n.t('MATLAB Version Not Supported')
    const requirement = vscode.l10n.t(
        'The Workspace panel requires MATLAB {minVersion} or later.',
        { minVersion: WSB_MINIMUM_RELEASE }
    )
    const upgrade = vscode.l10n.t('Please upgrade your MATLAB installation to use this feature.')

    return `<!DOCTYPE html>
<html lang="${getHtmlLang()}">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${escapeHtml(WORKSPACE_TITLE)}</title>
<style>
  body { font-family: var(--vscode-font-family); color: var(--vscode-foreground);
         padding: 20px; text-align: center; }
  .unsupported-message { margin-top: 50px; }
  .status-icon { font-size: 48px; margin-bottom: 20px; opacity: 0.5; }
</style></head>
<body>
  <div class="unsupported-message">
    <div class="status-icon">⚠️</div>
    <h3>${escapeHtml(heading)}</h3>
    <p>${escapeHtml(requirement)}</p>
    <p>${escapeHtml(upgrade)}</p>
  </div>
</body></html>`
}

export function getDisconnectedHtml (): string {
    const heading = vscode.l10n.t('MATLAB Disconnected')
    const unavailable = vscode.l10n.t('The workspace browser is not available because MATLAB is not connected.')
    const connect = vscode.l10n.t('Connect to MATLAB to view workspace variables.')

    return `<!DOCTYPE html>
<html lang="${getHtmlLang()}">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${escapeHtml(WORKSPACE_TITLE)}</title>
<style>
  body { font-family: var(--vscode-font-family); color: var(--vscode-foreground);
         padding: 20px; text-align: center; }
  .disconnected-message { margin-top: 50px; }
  .status-icon { font-size: 48px; margin-bottom: 20px; opacity: 0.5; }
</style></head>
<body>
  <div class="disconnected-message">
    <div class="status-icon">⚠️</div>
    <h3>${escapeHtml(heading)}</h3>
    <p>${escapeHtml(unavailable)}</p>
    <p>${escapeHtml(connect)}</p>
  </div>
</body></html>`
}

// Generates the full interactive HTML for the webview when MATLAB is connected and supported
export function getWebviewHtml (webview: vscode.Webview, extensionUri: vscode.Uri): string {
    const stylesUri = webview.asWebviewUri(
        vscode.Uri.joinPath(extensionUri, 'out', 'workspacebrowser', 'resources', 'webview.css')
    )
    const bundleUri = webview.asWebviewUri(
        vscode.Uri.joinPath(extensionUri, 'out', 'bundle.js')
    )
    const iconsBaseUri = webview.asWebviewUri(
        vscode.Uri.joinPath(extensionUri, 'out', 'workspacebrowser', 'resources')
    )

    return `<!DOCTYPE html>
<html lang="${getHtmlLang()}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(WORKSPACE_TITLE)}</title>
  ${getL10nBundleScriptTag()}
  <link rel="stylesheet" href="${stylesUri.toString()}">
</head>
<body role="application" data-icons-base-uri="${iconsBaseUri.toString()}" data-vscode-context='{"preventDefaultContextMenuItems":true}'>
  <div class="wsb-container">
    <div class="wsb-table-wrap" tabindex="-1">
      <table id="wsb-grid" class="wsb-table" role="grid" aria-label="Workspace" aria-multiselectable="true">
        <thead></thead>
        <tbody></tbody>
      </table>
    </div>
    <div class="wsb-status-bar" style="display:none" role="status" aria-live="polite"></div>
    <div class="sr-only" aria-live="assertive" aria-atomic="true" id="wsb-announcer"></div>
  </div>
  <script src="${bundleUri.toString()}"></script>
</body>
</html>`
}
