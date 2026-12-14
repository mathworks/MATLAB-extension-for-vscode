// Copyright 2026 The MathWorks, Inc.

import * as vscode from 'vscode'
import { assert, waitFor } from './utils'

suite('MATLAB browser editing', () => {
    teardown(async () => {
        // Discard untitled test documents even when an assertion fails.
        await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor')
    })

    // Activation can't be reset within this host, so this test runs first.
    test('Opening a MATLAB file activates the browser extension', async () => {
        const extension = vscode.extensions.getExtension('MathWorks.language-matlab')
        assert(extension !== undefined, 'MATLAB extension must be loaded')
        assert(!extension.isActive, 'MATLAB extension must start inactive')

        const folder = vscode.workspace.workspaceFolders?.[0]
        assert(folder !== undefined, 'The test workspace must be open')
        const document = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(folder.uri, 'hScript1.m'))
        assert(document.languageId === 'matlab', '.m files must be identified as MATLAB')
        await vscode.window.showTextDocument(document)
        await waitFor(() => extension.isActive, 'Opening hScript1.m must activate the MATLAB browser extension within 10 seconds')
    })

    test('MATLAB line comments toggle on and off', async () => {
        const original = 'disp hello\n'
        const document = await vscode.workspace.openTextDocument({ language: 'matlab', content: original })
        const editor = await vscode.window.showTextDocument(document)
        editor.selection = new vscode.Selection(0, 0, 0, document.lineAt(0).text.length)

        await vscode.commands.executeCommand('editor.action.commentLine')
        assert(document.lineAt(0).text.trimStart().startsWith('%'), 'Line commenting must use %')
        await vscode.commands.executeCommand('editor.action.commentLine')
        assert(document.getText() === original, 'Line commenting must toggle off')
    })

    test('MATLAB for-loop snippet is available', async () => {
        const document = await vscode.workspace.openTextDocument({ language: 'matlab', content: 'for' })
        await vscode.window.showTextDocument(document)
        await waitFor(async () => {
            const completions = await vscode.commands.executeCommand<vscode.CompletionList>(
                'vscode.executeCompletionItemProvider', document.uri, new vscode.Position(0, 3)
            )
            return completions?.items.some(item =>
                item.insertText instanceof vscode.SnippetString && item.insertText.value.startsWith('for ')
            ) ?? false
        }, 'The MATLAB for-loop snippet must be offered within 10 seconds')
    })
})
