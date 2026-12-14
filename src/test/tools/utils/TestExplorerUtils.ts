// Copyright 2026 The MathWorks, Inc.

import * as assert from 'assert'
import * as sinon from 'sinon'
import * as vscode from 'vscode'
import { extension } from '../../../extension'
import MatlabTestService from '../../../services/testing/MatlabTestService'
import * as PollingUtils from './PollingUtils'

/**
 * TestExplorerUtils
 * This is used for the integration tests under test/integration. These tests run using vscode/test-electron.
 *
 * The helpers read the MATLAB Test Explorer through the extension's private fields, so the
 * extension needs no test-only APIs. If any of these internals are renamed, update them here:
 *   - BaseService._owned           (owned disposables, which include the test service)
 *   - MatlabTestService.controller (the vscode.TestController behind the Test Explorer)
 *   - MatlabTestService.runner     (the MatlabTestRunner)
 *   - MatlabTestRunner.activeRuns  (runs in progress; a run is removed once run.end() is called)
*/

/* eslint-disable @typescript-eslint/no-explicit-any */

// Discovery and test runs go through MATLAB, which can be slow on CI machines
const MATLAB_TIMEOUT = 120000

export type TestOutcome = 'passed' | 'failed' | 'skipped'

interface ReportedTestResult {
    outcome: TestOutcome
    messages: vscode.TestMessage[]
}

function getTestService (): any {
    const owned: unknown[] = (extension as any)?._owned ?? []
    const service: any = owned.find(disposable => disposable instanceof MatlabTestService)
    if (service == null) {
        throw new Error('MATLAB test service not found. Is the extension active?')
    }
    return service
}

function getController (): vscode.TestController {
    return getTestService().controller
}

/**
 * Number of test runs the Test Explorer still shows as in progress
 */
function getActiveRunCount (): number {
    return getTestService().runner.activeRuns.size
}

/**
 * Normalize a file path the way VS Code does for Uri.fsPath (e.g. lowercase Windows drive letters)
 */
function normalizePath (filePath: string): string {
    return vscode.Uri.file(filePath).fsPath
}

function getChildren (item: vscode.TestItem): vscode.TestItem[] {
    const children: vscode.TestItem[] = []
    item.children.forEach(child => children.push(child))
    return children
}

/**
 * Results reported to VS Code (run.passed / failed / skipped) for the test methods of one test file,
 * looked up by method name
 */
export class TestExplorerResults {
    public constructor (
        private readonly methods: vscode.TestItem[],
        private readonly results: Map<string, ReportedTestResult>
    ) {}

    public assertOutcome (methodName: string, expected: TestOutcome): void {
        assert.strictEqual(this.getResult(methodName).outcome, expected, `Unexpected result for ${methodName}`)
    }

    public assertFailureMessageContains (methodName: string, expectedText: string): void {
        const message = String(this.getFailureMessage(methodName).message)
        assert.ok(message.includes(expectedText), `Unexpected failure message for ${methodName}: ${message}`)
    }

    /**
     * Assert the failure points at the given file and line (1-based, as shown in the editor)
     */
    public assertFailureLocation (methodName: string, filePath: string, line: number): void {
        const location = this.getFailureMessage(methodName).location
        assert.strictEqual(location?.uri.fsPath, normalizePath(filePath), `Failure for ${methodName} should point at ${filePath}`)
        assert.strictEqual(location?.range.start.line, line - 1, `Failure for ${methodName} should point at line ${line}`)
    }

    private getResult (methodName: string): ReportedTestResult {
        const method = this.methods.find(m => m.label === methodName)
        assert.ok(method != null, `Expected test method ${methodName} in the Test Explorer`)
        const result = this.results.get(method.id)
        assert.ok(result != null, `Expected a result for ${methodName}`)
        return result
    }

    private getFailureMessage (methodName: string): vscode.TestMessage {
        const result = this.getResult(methodName)
        assert.ok(result.messages.length > 0, `Expected a failure message for ${methodName}`)
        return result.messages[0]
    }
}

/**
 * Drives the MATLAB Test Explorer through the extension's real commands and reads back what it shows
 */
export class TestExplorerIntegrationTester {
    /**
     * Run the real "Add Test File" command. Only the native file dialog is stubbed.
     */
    public async addTestFile (filePath: string): Promise<void> {
        const openDialog = sinon.stub(vscode.window, 'showOpenDialog').resolves([vscode.Uri.file(filePath)])
        try {
            await vscode.commands.executeCommand('matlab.testing.addTestFile')
            assert.ok(openDialog.calledOnce, 'Expected "Add Test File" to open the file dialog')
        } finally {
            openDialog.restore()
        }
    }

    /**
     * Remove a test file from the Test Explorer, as the "Remove" context menu action does
     */
    public async removeTestFile (filePath: string): Promise<void> {
        const fileItem = this.getTestFileItem(filePath)
        if (fileItem != null) {
            await vscode.commands.executeCommand('matlab.testing.removeTestItem', fileItem)
        }
    }

    /**
     * Wait for the test file to be discovered and assert it is shown with exactly these test methods
     */
    public async assertTestMethods (filePath: string, expectedMethods: string[]): Promise<void> {
        const fileItem = await this.waitForTestMethods(filePath, expectedMethods.length)
        assert.strictEqual(fileItem.label, fileName(filePath))

        const methodLabels = getChildren(fileItem).map(child => child.label).sort()
        assert.deepStrictEqual(methodLabels, [...expectedMethods].sort())
    }

    /**
     * Run "MATLAB: Run All Tests" and wait until every test method in the file has a result
     * and the run has ended (so the Test Explorer no longer shows it as in progress)
     */
    public async runAllTestsAndWait (filePath: string, methodCount: number): Promise<TestExplorerResults> {
        const methods = getChildren(await this.waitForTestMethods(filePath, methodCount))
        const recorder = this.recordTestResults()
        try {
            await vscode.commands.executeCommand('matlab.testing.runAllTests')
            const finishedCount = (): number => methods.filter(m => recorder.results.has(m.id)).length
            await PollingUtils.poll(finishedCount, methods.length,
                `Expected every ${fileName(filePath)} test to finish`, MATLAB_TIMEOUT)
            await PollingUtils.poll(getActiveRunCount, 0,
                'Expected the test run to end after all tests reported results', MATLAB_TIMEOUT)
            return new TestExplorerResults(methods, recorder.results)
        } finally {
            recorder.dispose()
        }
    }

    private getTestFileItem (filePath: string): vscode.TestItem | undefined {
        const targetPath = normalizePath(filePath)
        let match: vscode.TestItem | undefined
        getController().items.forEach(item => {
            if (item.uri != null && item.uri.fsPath === targetPath) match = item
        })
        return match
    }

    private async waitForTestMethods (filePath: string, methodCount: number): Promise<vscode.TestItem> {
        const getMethodCount = (): number => this.getTestFileItem(filePath)?.children.size ?? 0
        await PollingUtils.poll(getMethodCount, methodCount,
            `Expected ${fileName(filePath)} and its ${methodCount} test methods in the Test Explorer`, MATLAB_TIMEOUT)

        const fileItem = this.getTestFileItem(filePath)
        assert.ok(fileItem != null, `Expected ${fileName(filePath)} in the Test Explorer`)
        return fileItem
    }

    /**
     * Record what the extension reports to VS Code for each test until `dispose` is called.
     * `results` maps each test item's ID to its reported result.
     */
    private recordTestResults (): { results: Map<string, ReportedTestResult>, dispose: () => void } {
        const controller = getController()
        const results = new Map<string, ReportedTestResult>()

        const createTestRun = sinon.stub(controller, 'createTestRun').callsFake((...args: any[]) => {
            const run: vscode.TestRun = (createTestRun.wrappedMethod as any).apply(controller, args)
            sinon.stub(run, 'passed').callsFake((...callArgs: any[]) => {
                results.set(callArgs[0].id, { outcome: 'passed', messages: [] })
                return (run.passed as any).wrappedMethod.apply(run, callArgs)
            })
            sinon.stub(run, 'failed').callsFake((...callArgs: any[]) => {
                const messages = callArgs[1] as vscode.TestMessage | vscode.TestMessage[]
                results.set(callArgs[0].id, { outcome: 'failed', messages: Array.isArray(messages) ? messages : [messages] })
                return (run.failed as any).wrappedMethod.apply(run, callArgs)
            })
            sinon.stub(run, 'skipped').callsFake((...callArgs: any[]) => {
                results.set(callArgs[0].id, { outcome: 'skipped', messages: [] })
                return (run.skipped as any).wrappedMethod.apply(run, callArgs)
            })
            return run
        })

        return {
            results,
            dispose: () => createTestRun.restore()
        }
    }
}

function fileName (filePath: string): string {
    return vscode.Uri.file(filePath).path.split('/').pop() ?? filePath
}
