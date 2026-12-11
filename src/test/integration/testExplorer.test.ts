// Copyright 2026 The MathWorks, Inc.
import * as path from 'path'
import * as utils from './../tools/utils/VSCodeUtils'
import { TestExplorerIntegrationTester } from './../tools/utils/TestExplorerUtils'

const SAMPLE_TEST_FILE = path.resolve(__dirname, '..', 'test-files', 'SampleTestClass.m')
const SAMPLE_TEST_METHODS = ['testPassing', 'testFailing', 'testIncomplete']

// Line of the failing verifyEqual in SampleTestClass.m (1-based). SampleTestClass.m has a
// matching comment, so update both if lines in that file move.
const FAILING_LINE = 10

suite('Test Explorer Integration Tests', () => {
    const testExplorer = new TestExplorerIntegrationTester()

    suiteSetup(async () => {
        await utils.openDocument('hScript1.m')
        await utils.assertMATLABConnected()
        await utils.closeAllDocuments()
        await testExplorer.addTestFile(SAMPLE_TEST_FILE)
    })

    suiteTeardown(async () => {
        await testExplorer.removeTestFile(SAMPLE_TEST_FILE)
    })

    test('Adding a test file shows its tests in the Test Explorer', async () => {
        await testExplorer.assertTestMethods(SAMPLE_TEST_FILE, SAMPLE_TEST_METHODS)
    })

    test('Running the added tests reports the expected results', async () => {
        const results = await testExplorer.runAllTestsAndWait(SAMPLE_TEST_FILE, SAMPLE_TEST_METHODS.length)

        results.assertOutcome('testPassing', 'passed')
        results.assertOutcome('testFailing', 'failed')
        results.assertOutcome('testIncomplete', 'skipped')
        results.assertFailureMessageContains('testFailing', 'verifyEqual failed')
        results.assertFailureLocation('testFailing', SAMPLE_TEST_FILE, FAILING_LINE)
    })
})
