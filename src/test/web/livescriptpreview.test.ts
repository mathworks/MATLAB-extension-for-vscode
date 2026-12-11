// Copyright 2026 The MathWorks, Inc.

import * as vscode from 'vscode'
import { render } from '../../../live-script-renderer'
import { assert, assertStays, waitFor } from './utils'

function previewTabs (): vscode.Tab[] {
    return vscode.window.tabGroups.all
        .flatMap(group => group.tabs)
        .filter(tab => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith('matlabLiveScriptPreview'))
}

function testFile (name: string): vscode.Uri {
    const folder = vscode.workspace.workspaceFolders?.[0]
    assert(folder !== undefined, 'The test workspace must be open')
    return vscode.Uri.joinPath(folder.uri, name)
}

suite('Live Script Preview in the browser', () => {
    teardown(async () => {
        await vscode.commands.executeCommand('workbench.action.closeAllEditors')
        await vscode.workspace.getConfiguration('MATLAB').update('showLiveScriptPreviewAutomatically', undefined, vscode.ConfigurationTarget.Global)
    })

    // The renderer used Node's Buffer to load its syntax highlighter, which a web
    // worker does not have. Rendering a code line exercises that path here.
    test('The renderer highlights code in the web extension host', async () => {
        const html = await render('for k = 1:3\n    disp(k)\nend\n', 'light')
        assert(html.includes('tm-keyword'), 'Code in the rendered live script must be syntax highlighted')
    })

    test('Opening a live script opens a preview to the side', async () => {
        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(testFile('hLiveScript1.m')))
        await waitFor(() => previewTabs().length === 1, 'Opening hLiveScript1.m must open a Live Script Preview within 10 seconds')
    })

    test('Open Preview opens a preview of the active live script', async function () {
        // Waits up to 10 seconds for no preview, then up to 10 seconds for one.
        this.timeout(30000)

        await vscode.workspace.getConfiguration('MATLAB').update('showLiveScriptPreviewAutomatically', false, vscode.ConfigurationTarget.Global)
        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(testFile('hLiveScript2.m')))
        // A preview opens asynchronously, so check for the same time the other tests wait for one.
        await assertStays(() => previewTabs().length === 0, 'No preview must open automatically within 10 seconds when the setting is off')

        await vscode.commands.executeCommand('matlab.openLiveScriptPreview')
        await waitFor(() => previewTabs().length === 1, 'Open Preview must open a Live Script Preview within 10 seconds')
    })
})
