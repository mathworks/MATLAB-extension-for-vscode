// Copyright 2026 The MathWorks, Inc.

import * as vscode from 'vscode'
import BrowserTelemetryLogger from '../services/telemetry/BrowserTelemetryLogger'
import { LiveScriptPreviewPanel } from '../livescriptpreview/LiveScriptPreviewPanel'

/** Basic editing support is already loaded by VS Code from package.json. */
export function activate (context: vscode.ExtensionContext): void {
    // The preview renders in the extension host and needs no MATLAB. With no
    // session, `matlab:` and `docid:` links report that MATLAB is not connected.
    const previewPanel = new LiveScriptPreviewPanel(context.extensionUri)
    context.subscriptions.push(previewPanel)
    previewPanel.register()

    context.subscriptions.push(vscode.window.registerTerminalProfileProvider('matlab.terminal-profile', {
        provideTerminalProfile () {
            // Display an error when creating a terminal in VS Code Web
            throw new Error(vscode.l10n.t({
                message: 'The MATLAB terminal is unavailable in Visual Studio Code for the Web. To run MATLAB code, use an installed version of Visual Studio Code with MATLAB installed.',
                comment: 'Shown when a user selects the MATLAB terminal profile in VS Code for the Web. The terminal requires the desktop version of VS Code and a local MATLAB installation.'
            }))
        }
    }))

    const logger = new BrowserTelemetryLogger(context.extension.packageJSON.version)
    logger.logEvent({
        eventKey: 'ML_VS_CODE_ENVIRONMENT',
        data: {
            machine_hash: vscode.env.machineId,
            locale: vscode.env.language,
            os_platform: 'web',
            vs_code_version: vscode.version
        }
    })
}
