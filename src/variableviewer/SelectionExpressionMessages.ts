// Copyright 2026 The MathWorks, Inc.

// Extension host only: uses vscode.l10n. The parser returns codes because it also runs in the webview;
// this file turns them into the validation text shown under the Select by index input box.

import * as vscode from 'vscode'
import { ParseError } from './grid/SelectionExpressionParser'

/**
 * The input box's validation message for a rejected expression. Each one names the variable or the
 * limit, so it says how to fix the input.
 * @param error - Why the parser rejected the expression.
 * @param varName - The variable the expression must refer to.
 * @returns The message, in the user's language.
 */
export function selectionExpressionErrorMessage (error: ParseError, varName: string): string {
    switch (error.code) {
        case 'needTwoIndices':
            return vscode.l10n.t({
                message: 'Use two indices, rows and columns, for example {example}',
                args: { example: `${varName}(1:5,:)` },
                comment: '{example} is a MATLAB indexing expression and is not translated.'
            })
        case 'wrongVariable':
            return vscode.l10n.t('This expression is for {typedName}, not {variableName}', { typedName: error.typedName, variableName: varName })
        case 'notPositions':
            return vscode.l10n.t({
                message: 'Use row and column numbers, for example {example}',
                args: { example: `${varName}([1,3:5],2)` },
                comment: '{example} is a MATLAB indexing expression and is not translated.'
            })
        case 'zeroStep':
            return vscode.l10n.t({ message: 'Step can\'t be 0', comment: 'The step is the middle number of a MATLAB range such as 1:2:9.' })
        case 'emptyRange':
            return vscode.l10n.t({
                message: '{range} is empty',
                args: { range: `${error.start}:${error.end}` },
                comment: '{range} is a MATLAB range such as 5:1 that contains no positions.'
            })
        case 'notWholeNumber':
            return vscode.l10n.t('Index must be a whole number from 1 to {length}', { length: error.length })
        case 'outside':
            return error.axis === 'row'
                ? vscode.l10n.t('Row {position} is outside {variableName} ({length} rows)', { position: error.value, variableName: varName, length: error.length })
                : vscode.l10n.t('Column {position} is outside {variableName} ({length} columns)', { position: error.value, variableName: varName, length: error.length })
        case 'tooManyRanges':
            return vscode.l10n.t('Too many separate ranges (more than {limit})', { limit: error.limit.toLocaleString(vscode.env.language) })
    }
}
