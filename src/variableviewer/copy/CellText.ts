// Copyright 2026 The MathWorks, Inc.

// Shared by the webview and the extension host bundles: must not import vscode or Node modules.

/**
 * The text a cell shows. The grid, the cell's accessible name and copy all go through this one function,
 * so copy always gives what the user sees and hears. MATLAB formats the text, so today it is the
 * string MATLAB sent; any presentation added in the UI later belongs here, and copy follows it unchanged.
 * @param raw - The cell string received from MATLAB.
 * @returns The text shown for the cell.
 */
export function cellDisplayText (raw: string): string {
    return raw
}
