// Copyright 2026 The MathWorks, Inc.

import * as vscode from 'vscode'
import 'mocha/mocha'
import { assert } from './utils'

export async function run (): Promise<void> {
    // The runner disables VS Code telemetry and creates a fresh browser context.
    // Disable MATLAB telemetry before opening any MATLAB document or triggering activation.
    await vscode.workspace.getConfiguration('MATLAB').update('telemetry', false, vscode.ConfigurationTarget.Global)
    assert(!vscode.env.isTelemetryEnabled, 'VS Code telemetry must be disabled in the web test host')
    assert(vscode.workspace.getConfiguration('MATLAB').get<boolean>('telemetry') === false, 'MATLAB telemetry must be disabled before activation')

    mocha.setup({ ui: 'tdd', reporter: 'spec', timeout: 20000 })
    // Register tests after Mocha installs the suite/test globals.
    await import('./editing.test')
    await import('./livescriptpreview.test')

    await new Promise<void>((resolve, reject) => {
        mocha.run(failures => {
            if (failures > 0) {
                reject(new Error(`${failures} tests failed.`))
            } else {
                resolve()
            }
        })
    })
}
