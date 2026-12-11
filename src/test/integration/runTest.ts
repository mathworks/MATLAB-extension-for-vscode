// Copyright 2026 The MathWorks, Inc.

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { runTests } from '@vscode/test-electron'
import { GlobSync } from 'glob'
import * as PollingUtils from '../tools/utils/PollingUtils'

/**
 * Remove a temporary user-data dir without failing the test run.
 *
 * On Windows, VS Code helper processes (e.g. the agent host or crash reporter) can keep files in the
 * user-data dir locked briefly after VS Code exits, so removal is retried. If it still fails, the files
 * that could not be removed are logged to show what held the lock, and the run continues.
 */
function removeUserDataDir (userDataDir: string): void {
    try {
        // Retries on EBUSY/EPERM with a linear backoff: at most ~3s in total
        fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 })
    } catch (err) {
        const remaining = listRemainingFiles(userDataDir)
        console.warn(
            `Could not remove temporary user-data dir ${userDataDir}: ${String(err)}\n` +
            `Remaining files (${remaining.length}):\n  ${remaining.slice(0, 50).join('\n  ')}`
        )
    }
}

function listRemainingFiles (dir: string, root = dir): string[] {
    let entries: fs.Dirent[]
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
        return []
    }
    return entries.flatMap(entry => {
        const fullPath = path.join(dir, entry.name)
        return entry.isDirectory() ? listRemainingFiles(fullPath, root) : [path.relative(root, fullPath)]
    })
}

async function main (): Promise<void> {
    try {
        const version = process.env.VSCODE_VERSION === 'insider' ? 'insiders' : 'stable'

        // The folder containing the Extension Manifest package.json
        const extensionDevelopmentPath = path.resolve(__dirname, '../../../')

        // The path to the in-process test runner
        const extensionTestsPath = path.resolve(__dirname, './index')

        const testsRoot = path.resolve(__dirname)
        const tests = new GlobSync('**/**.test.js', { cwd: testsRoot }).found
        let firstRun = true
        for (const test of tests) {
            if (!firstRun) await PollingUtils.pause(30000) // wait for state to be reset before running next test

            // Use a fresh user-data dir so test sources persisted by previous runs don't leak in
            const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'matlab-vscode-integ-'))
            try {
                await runTests({
                    version,
                    extensionDevelopmentPath,
                    extensionTestsPath,
                    extensionTestsEnv: { test },
                    launchArgs: ['--user-data-dir', userDataDir]
                })
            } finally {
                removeUserDataDir(userDataDir)
            }
            firstRun = false
        }
    } catch (err) {
        console.log(err)
        console.error('Failed to run tests')
        process.exit(1)
    }
}

void main()
