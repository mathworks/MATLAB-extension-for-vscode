// Copyright 2022 - 2026 The MathWorks, Inc.

import * as vscode from 'vscode'

export default {
    MATLAB_CLOSED: {
        message: vscode.l10n.t('MATLAB has been closed. Some functionality might be unavailable.'),
        options: [vscode.l10n.t('Restart MATLAB')]
    },
    MATLAB_LAUNCH_FAILED: {
        message: vscode.l10n.t('MATLAB was unable to start. If MATLAB is installed, confirm that the MATLAB executable path setting is properly configured.'),
        options: [vscode.l10n.t('Get MATLAB'), vscode.l10n.t('Open settings'), vscode.l10n.t('Do not show again')]
    },
    FEATURE_UNAVAILABLE: {
        message: vscode.l10n.t('This feature is not available without MATLAB running.'),
        options: [vscode.l10n.t('Start MATLAB'), vscode.l10n.t('Do not show again')]
    },
    FEATURE_UNAVAILABLE_NO_MATLAB: {
        message: vscode.l10n.t('This feature is not available without MATLAB installed. If MATLAB is installed, confirm that the MATLAB executable path setting is properly configured.'),
        options: [vscode.l10n.t('Get MATLAB'), vscode.l10n.t('Open settings'), vscode.l10n.t('Do not show again')]
    }
}
