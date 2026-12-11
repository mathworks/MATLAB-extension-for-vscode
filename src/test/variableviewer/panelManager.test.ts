// Copyright 2026 The MathWorks, Inc.

// Tests for VariableViewerPanelManager: verifies panel creation, reuse,
// disposal, server response routing, type transitions, and MATLAB lifecycle.

import { expect } from 'chai'
import * as os from 'os'
import * as sinon from 'sinon'
import * as vscode from 'vscode'
import { createPanelManagerHarness, disposeAllHarnesses } from './helpers'
import { CopySummary, ResolvedCopySelection } from '../../variableviewer/copy/CopyTypes'
import { OPEN_SELECTION_COMMAND } from '../../workspacebrowser/types'
import { DEFAULT_CONFIG } from '../../variableviewer/grid/GridConfig'

const COPY_SUMMARY: CopySummary = { rows: 2, cols: 1, entire: false, kind: 'array', description: 'row 1 column 1 to row 2 column 1' }
const COPY_SELECTION: ResolvedCopySelection = { varName: 'a', numRows: 2, numCols: 1, rows: [{ start: 1, end: 2 }], cols: [{ start: 1, end: 1 }] }

// ── Tests ────────────────────────────────────────────────────────

suite('VariableViewerPanelManager', () => {
    teardown(() => {
        disposeAllHarnesses()
        sinon.restore()
    })

    // Verifies that opening a variable creates a new WebviewPanel tab
    test('openVariable creates a new panel when none exists for that variable', () => {
        // Setup
        const { manager, createdPanels } = createPanelManagerHarness()

        // Exercise
        manager.openVariable('myMatrix')

        // Verify
        expect(createdPanels).to.have.lengthOf(1)
        expect(createdPanels[0].title).to.equal('myMatrix')
    })

    // Verifies duplicate prevention — second open reveals existing tab
    test('openVariable reveals existing panel instead of creating a duplicate', () => {
        // Setup
        const { manager, createdPanels, getLastPanel } = createPanelManagerHarness()
        manager.openVariable('myMatrix')
        const panel = getLastPanel()

        // Exercise
        manager.openVariable('myMatrix')

        // Verify
        expect(createdPanels).to.have.lengthOf(1)
        expect(panel.reveal.calledOnce).to.equal(true)
    })

    // Verifies that opening a variable sends QueryVariable request
    test('openVariable sends QueryVariable request to server', () => {
        // Setup
        const { manager, sendRequest } = createPanelManagerHarness()

        // Exercise
        manager.openVariable('data')

        // Verify
        const request = sendRequest.getCalls().find(
            (c: sinon.SinonSpyCall) => c.args[0]?.type === 'QueryVariable' && c.args[0]?.varName === 'data'
        )
        expect(request).to.not.be.undefined
    })

    // Verifies that closing a tab removes it from tracking
    test('panel disposal removes entry from the map', () => {
        // Setup
        const { manager, createdPanels, getLastPanel } = createPanelManagerHarness()
        manager.openVariable('temp')
        const panel = getLastPanel()
        const disposeCallback = panel.onDidDispose.firstCall.args[0]

        // Exercise
        disposeCallback()
        manager.openVariable('temp')

        // Verify
        expect(createdPanels).to.have.lengthOf(2)
    })

    // Verifies that VariableResponse updates the panel title to the variable name
    test('VariableResponse updates panel title to variable name', () => {
        // Setup
        const { manager, serviceListener, getLastPanel } = createPanelManagerHarness()
        manager.openVariable('A')
        const panel = getLastPanel()

        // Exercise
        serviceListener({
            type: 'VariableResponse',
            varName: 'A',
            metadata: { dataType: 'double', size: [10, 20], isSparse: false, isTall: false },
            cells: { data: [['1']], startRow: 1, startCol: 1 }
        })
        const result = panel.title

        // Verify
        expect(result).to.equal('A')
    })

    // Verifies that VariableDeleted shows deletion message
    test('VariableDeleted response shows deletion message in panel', () => {
        // Setup
        const { manager, serviceListener, getLastPanel } = createPanelManagerHarness()
        manager.openVariable('gone')
        const panel = getLastPanel()

        // Exercise
        serviceListener({ type: 'VariableDeleted', varName: 'gone' })
        const result = panel.webview.html

        // Verify
        expect(result).to.include('gone')
    })

    // Verifies that MATLAB disconnection disposes all panels
    test('MATLAB disconnect disposes all open panels', () => {
        // Setup
        const { manager, stateChangedCallback, createdPanels } = createPanelManagerHarness()
        manager.openVariable('x')
        manager.openVariable('y')

        // Exercise
        stateChangedCallback('connected', 'disconnected')

        // Verify
        for (const panel of createdPanels) {
            expect(panel.dispose.calledOnce).to.equal(true)
        }
    })

    // Verifies that opening while disconnected is a no-op
    test('openVariable while disconnected does not create a panel', () => {
        // Setup
        const { manager, mvm, createdPanels } = createPanelManagerHarness()
        mvm.getMatlabState.returns('disconnected')

        // Exercise
        manager.openVariable('z')

        // Verify
        expect(createdPanels).to.have.lengthOf(0)
    })

    // Verifies that VariableResponse with preview posts to webview
    test('VariableResponse with preview posts variableResponse with preview to webview', () => {
        // Setup
        const { manager, serviceListener, getLastPanel } = createPanelManagerHarness()
        manager.openVariable('s')
        const panel = getLastPanel()

        // Exercise
        serviceListener({
            type: 'VariableResponse',
            varName: 's',
            metadata: { dataType: 'struct', size: [1, 1], isSparse: false, isTall: false },
            preview: 'Name: [1x1 string]'
        })
        const msg = panel.webview.postMessage.getCalls().find(
            (c: sinon.SinonSpyCall) => c.args[0]?.type === 'variableResponse' && c.args[0]?.preview != null
        )

        // Verify
        expect(msg).to.not.be.undefined
        expect(msg!.args[0].preview).to.equal('Name: [1x1 string]')
    })

    // Verifies that VariableResponse with cells posts to webview without preview
    test('VariableResponse for supported type posts cells to webview without preview', () => {
        // Setup
        const { manager, serviceListener, getLastPanel } = createPanelManagerHarness()
        manager.openVariable('nums')
        const panel = getLastPanel()

        // Exercise
        serviceListener({
            type: 'VariableResponse',
            varName: 'nums',
            metadata: { dataType: 'double', size: [5, 5], isSparse: false, isTall: false },
            cells: { data: [['1', '2'], ['3', '4']], startRow: 1, startCol: 1 }
        })
        const msg = panel.webview.postMessage.getCalls().find(
            (c: sinon.SinonSpyCall) => c.args[0]?.type === 'variableResponse' && c.args[0]?.cells != null
        )

        // Verify
        expect(msg).to.not.be.undefined
        expect(msg!.args[0].cells.data[0][0]).to.equal('1')
        expect(msg!.args[0].preview).to.be.undefined
    })

    // Verifies that 1-based server indices are converted to 0-based for the webview
    test('VariableResponse converts 1-based cell indices to 0-based for webview', () => {
        // Setup
        const { manager, serviceListener, getLastPanel } = createPanelManagerHarness()
        manager.openVariable('paged')
        const panel = getLastPanel()

        // Exercise
        serviceListener({
            type: 'VariableResponse',
            varName: 'paged',
            metadata: { dataType: 'double', size: [100, 100], isSparse: false, isTall: false },
            cells: { data: [['42']], startRow: 51, startCol: 21 }
        })
        const msg = panel.webview.postMessage.getCalls().find(
            (c: sinon.SinonSpyCall) => c.args[0]?.type === 'variableResponse' && c.args[0]?.cells != null
        )

        // Verify
        expect(msg).to.not.be.undefined
        expect(msg!.args[0].cells.startRow).to.equal(50)
        expect(msg!.args[0].cells.startCol).to.equal(20)
    })

    // Verifies that webview ready re-sends cached state for unsupported types
    test('webview ready re-sends cached variableResponse for unsupported type', () => {
        // Setup
        const { manager, serviceListener, getLastPanel, getWebviewHandler } = createPanelManagerHarness()
        manager.openVariable('cached')
        const panel = getLastPanel()
        serviceListener({
            type: 'VariableResponse',
            varName: 'cached',
            metadata: { dataType: 'struct', size: [1, 1], isSparse: false, isTall: false },
            preview: '[1x1 struct]'
        })
        panel.webview.postMessage.resetHistory()
        const handler = getWebviewHandler(panel)

        // Exercise
        handler({ type: 'ready' })
        const msg = panel.webview.postMessage.getCalls().find(
            (c: sinon.SinonSpyCall) => c.args[0]?.type === 'variableResponse'
        )

        // Verify
        expect(msg).to.not.be.undefined
        expect(msg!.args[0].metadata.dataType).to.equal('struct')
    })

    // Verifies that webview ready re-queries server for grid-type variables
    test('webview ready re-queries server for grid type', () => {
        // Setup
        const { manager, serviceListener, getLastPanel, getWebviewHandler, sendRequest } = createPanelManagerHarness()
        manager.openVariable('cached')
        const panel = getLastPanel()
        serviceListener({
            type: 'VariableResponse',
            varName: 'cached',
            metadata: { dataType: 'int32', size: [2, 3], isSparse: false, isTall: false },
            cells: { data: [['1']], startRow: 1, startCol: 1 }
        })
        sendRequest.resetHistory()
        const handler = getWebviewHandler(panel)

        // Exercise
        handler({ type: 'ready' })

        // Verify
        expect(sendRequest.calledWith({ type: 'QueryVariable', varName: 'cached', pageRows: DEFAULT_CONFIG.chunkRows, pageCols: DEFAULT_CONFIG.chunkCols })).to.be.true
    })

    // Verifies that webview ready with no cache sends QueryVariable
    test('webview ready with no cache sends QueryVariable', () => {
        // Setup
        const { manager, getLastPanel, getWebviewHandler, sendRequest } = createPanelManagerHarness()
        manager.openVariable('fresh')
        const panel = getLastPanel()
        sendRequest.resetHistory()
        const handler = getWebviewHandler(panel)

        // Exercise
        handler({ type: 'ready' })

        // Verify
        const request = sendRequest.getCalls().find(
            (c: sinon.SinonSpyCall) => c.args[0]?.type === 'QueryVariable' && c.args[0]?.varName === 'fresh'
        )
        expect(request).to.not.be.undefined
    })

    // Verifies that requestPage message is forwarded as QueryPage
    test('requestPage webview message sends QueryPage to server', () => {
        // Setup
        const { manager, getLastPanel, getWebviewHandler, sendRequest } = createPanelManagerHarness()
        manager.openVariable('big')
        const panel = getLastPanel()
        sendRequest.resetHistory()
        const handler = getWebviewHandler(panel)

        // Exercise
        handler({ type: 'requestPage', varName: 'big', startRow: 50, startCol: 0 })

        // Verify
        const request = sendRequest.getCalls().find(
            (c: sinon.SinonSpyCall) =>
                c.args[0]?.type === 'QueryPage' &&
                c.args[0]?.startRow === 51 &&
                c.args[0]?.startCol === 1
        )
        expect(request).to.not.be.undefined
    })

    // Verifies that both page requests carry the grid's chunk size. MATLAB returns pages of the size it is
    // asked for, so the grid config is the only definition of the page size; a request without it would
    // leave the cache's chunk boundaries and MATLAB's pages free to disagree
    test('QueryVariable and QueryPage carry the grid chunk size as the page size', () => {
        // Setup
        const { manager, getLastPanel, getWebviewHandler, sendRequest } = createPanelManagerHarness()

        // Exercise
        manager.openVariable('sized')
        getWebviewHandler(getLastPanel())({ type: 'requestPage', varName: 'sized', startRow: 50, startCol: 20 })

        // Verify
        const pageSize = { pageRows: DEFAULT_CONFIG.chunkRows, pageCols: DEFAULT_CONFIG.chunkCols }
        expect(sendRequest.calledWith({ type: 'QueryVariable', varName: 'sized', ...pageSize })).to.equal(true)
        expect(sendRequest.calledWith({ type: 'QueryPage', varName: 'sized', startRow: 51, startCol: 21, ...pageSize })).to.equal(true)
    })

    // Verifies that workspace refresh with missing variable triggers deletion flow
    test('onWorkspaceRefreshed triggers deletion when variable is absent', () => {
        // Setup
        const { manager, serviceListener, getLastPanel } = createPanelManagerHarness()
        manager.openVariable('gone')
        const panel = getLastPanel()
        serviceListener({
            type: 'VariableResponse',
            varName: 'gone',
            metadata: { dataType: 'double', size: [3, 3], isSparse: false, isTall: false },
            cells: { data: [['1']], startRow: 1, startCol: 1 }
        })
        panel.webview.postMessage.resetHistory()

        // Exercise
        manager.onWorkspaceRefreshed([
            { name: 'other', className: 'double', size: '5x5' }
        ])
        const deletedMsg = panel.webview.postMessage.getCalls().find(
            (c: sinon.SinonSpyCall) => c.args[0]?.type === 'variableDeleted'
        )

        // Verify
        expect(deletedMsg).to.not.be.undefined
        expect(deletedMsg!.args[0].varName).to.equal('gone')
        expect(panel.webview.html).to.include('gone')
    })

    // Verifies that workspace refresh with changed class re-queries
    test('onWorkspaceRefreshed re-queries when class changes', () => {
        // Setup
        const { manager, serviceListener, sendRequest } = createPanelManagerHarness()
        manager.openVariable('data')
        serviceListener({
            type: 'VariableResponse',
            varName: 'data',
            metadata: { dataType: 'double', size: [3, 3], isSparse: false, isTall: false },
            cells: { data: [['1']], startRow: 1, startCol: 1 }
        })
        sendRequest.resetHistory()

        // Exercise
        manager.onWorkspaceRefreshed([
            { name: 'data', className: 'single', size: '3x3' }
        ])

        // Verify
        const request = sendRequest.getCalls().find(
            (c: sinon.SinonSpyCall) => c.args[0]?.type === 'QueryVariable' && c.args[0]?.varName === 'data'
        )
        expect(request).to.not.be.undefined
    })

    // Verifies that workspace refresh with same class/size posts dataStale
    test('onWorkspaceRefreshed posts dataStale when class and size unchanged', () => {
        // Setup
        const { manager, serviceListener, getLastPanel } = createPanelManagerHarness()
        manager.openVariable('stable')
        const panel = getLastPanel()
        serviceListener({
            type: 'VariableResponse',
            varName: 'stable',
            metadata: { dataType: 'double', size: [4, 5], isSparse: false, isTall: false },
            cells: { data: [['1']], startRow: 1, startCol: 1 }
        })
        panel.webview.postMessage.resetHistory()

        // Exercise
        manager.onWorkspaceRefreshed([
            { name: 'stable', className: 'double', size: '4x5' }
        ])
        const staleMsg = panel.webview.postMessage.getCalls().find(
            (c: sinon.SinonSpyCall) => c.args[0]?.type === 'dataStale'
        )

        // Verify
        expect(staleMsg).to.not.be.undefined
    })

    // Verifies that VariableChanged push event triggers a re-query
    test('VariableChanged push event triggers QueryVariable re-query', () => {
        // Setup
        const { manager, serviceListener, sendRequest } = createPanelManagerHarness()
        manager.openVariable('v')
        sendRequest.resetHistory()

        // Exercise
        serviceListener({
            type: 'VariableChanged',
            varName: 'v',
            className: 'double',
            size: [10, 10]
        })

        // Verify
        const request = sendRequest.getCalls().find(
            (c: sinon.SinonSpyCall) => c.args[0]?.type === 'QueryVariable' && c.args[0]?.varName === 'v'
        )
        expect(request).to.not.be.undefined
    })

    // Verifies that MATLAB idle transition posts dataStale to visible supported panels
    test('MATLAB idle transition posts dataStale to visible supported panel', () => {
        // Setup
        const { manager, serviceListener, getLastPanel, promptChangeCallback } = createPanelManagerHarness()
        manager.openVariable('a')
        const panel = getLastPanel()
        serviceListener({
            type: 'VariableResponse',
            varName: 'a',
            metadata: { dataType: 'double', size: [4, 1], isSparse: false, isTall: false },
            cells: { data: [['1']], startRow: 1, startCol: 1 }
        })
        panel.webview.postMessage.resetHistory()

        // Exercise
        promptChangeCallback('', true)
        const staleMsg = panel.webview.postMessage.getCalls().find(
            (c: sinon.SinonSpyCall) => c.args[0]?.type === 'dataStale'
        )

        // Verify
        expect(staleMsg).to.not.be.undefined
    })

    // Verifies that MATLAB idle transition re-queries unsupported panels
    test('MATLAB idle transition re-queries unsupported panel', () => {
        // Setup
        const { manager, serviceListener, sendRequest, promptChangeCallback } = createPanelManagerHarness()
        manager.openVariable('s')
        serviceListener({
            type: 'VariableResponse',
            varName: 's',
            metadata: { dataType: 'struct', size: [1, 1], isSparse: false, isTall: false },
            preview: 'struct preview'
        })
        sendRequest.resetHistory()

        // Exercise
        promptChangeCallback('', true)

        // Verify
        const request = sendRequest.getCalls().find(
            (c: sinon.SinonSpyCall) => c.args[0]?.type === 'QueryVariable' && c.args[0]?.varName === 's'
        )
        expect(request).to.not.be.undefined
    })

    // Verifies that MATLAB idle transition skips hidden panels
    test('MATLAB idle transition skips hidden panels', () => {
        // Setup
        const { manager, serviceListener, getLastPanel, promptChangeCallback } = createPanelManagerHarness()
        manager.openVariable('a')
        const panel = getLastPanel()
        serviceListener({
            type: 'VariableResponse',
            varName: 'a',
            metadata: { dataType: 'double', size: [4, 1], isSparse: false, isTall: false },
            cells: { data: [['1']], startRow: 1, startCol: 1 }
        })
        panel.visible = false
        panel.webview.postMessage.resetHistory()

        // Exercise
        promptChangeCallback('', true)
        const staleMsg = panel.webview.postMessage.getCalls().find(
            (c: sinon.SinonSpyCall) => c.args[0]?.type === 'dataStale'
        )

        // Verify
        expect(staleMsg).to.be.undefined
    })

    // Verifies that MATLAB busy transition does not invalidate
    test('MATLAB busy transition does not invalidate panels', () => {
        // Setup
        const { manager, serviceListener, getLastPanel, promptChangeCallback } = createPanelManagerHarness()
        manager.openVariable('a')
        const panel = getLastPanel()
        serviceListener({
            type: 'VariableResponse',
            varName: 'a',
            metadata: { dataType: 'double', size: [4, 1], isSparse: false, isTall: false },
            cells: { data: [['1']], startRow: 1, startCol: 1 }
        })
        panel.webview.postMessage.resetHistory()

        // Exercise
        promptChangeCallback('', false)
        const staleMsg = panel.webview.postMessage.getCalls().find(
            (c: sinon.SinonSpyCall) => c.args[0]?.type === 'dataStale'
        )

        // Verify
        expect(staleMsg).to.be.undefined
    })

    // Verifies that a sparse numeric array is unsupported (has preview, no cells)
    test('sparse numeric array receives preview via VariableResponse', () => {
        // Setup
        const { manager, serviceListener, getLastPanel } = createPanelManagerHarness()
        manager.openVariable('sp')
        const panel = getLastPanel()

        // Exercise
        serviceListener({
            type: 'VariableResponse',
            varName: 'sp',
            metadata: { dataType: 'double', size: [100, 100], isSparse: true, isTall: false },
            preview: '  (1,1)  1\n  (2,2)  2'
        })
        const msg = panel.webview.postMessage.getCalls().find(
            (c: sinon.SinonSpyCall) => c.args[0]?.type === 'variableResponse' && c.args[0]?.preview != null
        )

        // Verify
        expect(msg).to.not.be.undefined
        expect(msg!.args[0].cells).to.be.undefined
    })

    // Verifies that a tall array is unsupported
    test('tall array receives preview via VariableResponse', () => {
        // Setup
        const { manager, serviceListener, getLastPanel } = createPanelManagerHarness()
        manager.openVariable('t')
        const panel = getLastPanel()

        // Exercise
        serviceListener({
            type: 'VariableResponse',
            varName: 't',
            metadata: { dataType: 'double', size: [Infinity, 3], isSparse: false, isTall: true },
            preview: 'M tall double'
        })
        const msg = panel.webview.postMessage.getCalls().find(
            (c: sinon.SinonSpyCall) => c.args[0]?.type === 'variableResponse' && c.args[0]?.preview != null
        )

        // Verify
        expect(msg).to.not.be.undefined
        expect(msg!.args[0].cells).to.be.undefined
    })

    // Verifies that an N-D array is unsupported
    test('N-dimensional array receives preview via VariableResponse', () => {
        // Setup
        const { manager, serviceListener, getLastPanel } = createPanelManagerHarness()
        manager.openVariable('nd')
        const panel = getLastPanel()

        // Exercise
        serviceListener({
            type: 'VariableResponse',
            varName: 'nd',
            metadata: { dataType: 'double', size: [3, 4, 5], isSparse: false, isTall: false },
            preview: 'val(:,:,1) = ...'
        })
        const msg = panel.webview.postMessage.getCalls().find(
            (c: sinon.SinonSpyCall) => c.args[0]?.type === 'variableResponse' && c.args[0]?.preview != null
        )

        // Verify
        expect(msg).to.not.be.undefined
        expect(msg!.args[0].cells).to.be.undefined
    })

    // Verifies that a 2-D numeric array is supported (has cells, no preview)
    test('2-D numeric array receives cells via VariableResponse', () => {
        // Setup
        const { manager, serviceListener, getLastPanel } = createPanelManagerHarness()
        manager.openVariable('m')
        const panel = getLastPanel()

        // Exercise
        serviceListener({
            type: 'VariableResponse',
            varName: 'm',
            metadata: { dataType: 'double', size: [5, 5], isSparse: false, isTall: false },
            cells: { data: [['1', '2'], ['3', '4']], startRow: 1, startCol: 1 }
        })
        const msg = panel.webview.postMessage.getCalls().find(
            (c: sinon.SinonSpyCall) => c.args[0]?.type === 'variableResponse' && c.args[0]?.cells != null
        )

        // Verify
        expect(msg).to.not.be.undefined
        expect(msg!.args[0].preview).to.be.undefined
    })

    // Verifies that openVariable with an old MATLAB release is a no-op
    test('openVariable with old MATLAB release does not create a panel', () => {
        // Setup
        const { manager, mvm, createdPanels } = createPanelManagerHarness()
        mvm.getMatlabRelease.returns('R2022b')

        // Exercise
        manager.openVariable('x')

        // Verify
        expect(createdPanels).to.have.lengthOf(0)
    })

    // Verifies that openVariable with null MATLAB release is a no-op
    test('openVariable with null MATLAB release does not create a panel', () => {
        // Setup
        const { manager, mvm, createdPanels } = createPanelManagerHarness()
        mvm.getMatlabRelease.returns(null)

        // Exercise
        manager.openVariable('x')

        // Verify
        expect(createdPanels).to.have.lengthOf(0)
    })

    // Verifies that server Error with "not found" triggers deletion flow
    test('Error response with not-found message triggers deletion flow', () => {
        // Setup
        const { manager, serviceListener, getLastPanel } = createPanelManagerHarness()
        manager.openVariable('missing')
        const panel = getLastPanel()

        // Exercise
        serviceListener({
            type: 'Error',
            varName: 'missing',
            requestType: 'QueryVariable',
            message: 'Undefined function or variable not found'
        })
        const deletedMsg = panel.webview.postMessage.getCalls().find(
            (c: sinon.SinonSpyCall) => c.args[0]?.type === 'variableDeleted'
        )

        // Verify
        expect(deletedMsg).to.not.be.undefined
        expect(deletedMsg!.args[0].varName).to.equal('missing')
        expect(panel.webview.html).to.include('missing')
    })

    // Verifies that server Error response with "timeout" translates to timeout message
    test('Error response with timeout message translates to timed out', () => {
        // Setup
        const { manager, serviceListener, getLastPanel } = createPanelManagerHarness()
        manager.openVariable('slow')
        const panel = getLastPanel()

        // Exercise
        serviceListener({
            type: 'Error',
            varName: 'slow',
            requestType: 'QueryVariable',
            message: 'Request timed out after 30s'
        })
        const errorMsg = panel.webview.postMessage.getCalls().find(
            (c: sinon.SinonSpyCall) => c.args[0]?.type === 'error'
        )

        // Verify
        expect(errorMsg).to.not.be.undefined
        expect(errorMsg!.args[0].message).to.include('timed out')
    })

    // Verifies that server Error response with unknown message translates to generic error
    test('Error response with unknown message translates to generic unable to retrieve', () => {
        // Setup
        const { manager, serviceListener, getLastPanel } = createPanelManagerHarness()
        manager.openVariable('broken')
        const panel = getLastPanel()

        // Exercise
        serviceListener({
            type: 'Error',
            varName: 'broken',
            requestType: 'QueryVariable',
            message: 'Internal engine failure XYZ'
        })
        const errorMsg = panel.webview.postMessage.getCalls().find(
            (c: sinon.SinonSpyCall) => c.args[0]?.type === 'error'
        )

        // Verify
        expect(errorMsg).to.not.be.undefined
        expect(errorMsg!.args[0].message).to.include('Unable to retrieve')
    })

    // Verifies that idle transition skips panels with no cached variable state
    test('MATLAB idle transition skips panels with no cached state', () => {
        // Setup
        const { manager, getLastPanel, promptChangeCallback } = createPanelManagerHarness()
        manager.openVariable('fresh')
        const panel = getLastPanel()
        panel.webview.postMessage.resetHistory()

        // Exercise
        promptChangeCallback('', true)
        const staleMsg = panel.webview.postMessage.getCalls().find(
            (c: sinon.SinonSpyCall) => c.args[0]?.type === 'dataStale'
        )

        // Verify
        expect(staleMsg).to.be.undefined
    })
})

// ── Select by index ──────────────────────────────────────────────
// The input box is VS Code's own; the test runner's vscode mock has no showInputBox, so each test
// installs a stub and restores the original afterwards.

suite('VariableViewerPanelManager — select by index', () => {
    const vscodeWindow = vscode.window as unknown as Record<string, unknown>
    let originalShowInputBox: unknown

    setup(() => {
        originalShowInputBox = vscodeWindow.showInputBox
    })

    teardown(() => {
        vscodeWindow.showInputBox = originalShowInputBox
        disposeAllHarnesses()
        sinon.restore()
    })

    /** Lets the awaited input box resolve and the manager react. */
    async function settle (): Promise<void> {
        await new Promise<void>(resolve => setImmediate(resolve))
    }

    const request = { type: 'openSelectByIndex', varName: 'x', initialValue: 'x(2:3,:)', numRows: 10, numCols: 4 }

    // The box is pre-filled with the current selection, selected so typing replaces it, and every
    // keystroke is checked with the same parser the webview applies the result with
    test('openSelectByIndex opens the input box pre-filled, with the value selected and a validating parser', async () => {
        // Setup
        const showInputBox = sinon.stub().resolves(undefined)
        vscodeWindow.showInputBox = showInputBox
        const { manager, getLastPanel, getWebviewHandler } = createPanelManagerHarness()
        manager.openVariable('x')

        // Exercise
        getWebviewHandler(getLastPanel())(request)
        await settle()

        // Verify
        expect(showInputBox.calledOnce).to.equal(true)
        const options = showInputBox.firstCall.args[0]
        expect(options.value).to.equal('x(2:3,:)')
        expect(options.valueSelection).to.deep.equal([0, 8])
        expect(options.prompt).to.include('x([1,3:5],:)')
        expect(options.validateInput('x(11,1)')).to.equal('Row 11 is outside x (10 rows)')
        expect(options.validateInput('x(1,:)')).to.equal(null)
    })

    // An accepted expression goes back to the webview, which applies it
    test('accepting the box posts selectByIndexAccepted with the text', async () => {
        // Setup
        vscodeWindow.showInputBox = sinon.stub().resolves('x(1,2)')
        const { manager, getLastPanel, getWebviewHandler } = createPanelManagerHarness()
        manager.openVariable('x')
        const panel = getLastPanel()
        panel.webview.postMessage.resetHistory()

        // Exercise
        getWebviewHandler(panel)(request)
        await settle()

        // Verify
        const posted = panel.webview.postMessage.getCalls().map((c: sinon.SinonSpyCall) => c.args[0])
        expect(posted).to.deep.include({ type: 'selectByIndexAccepted', text: 'x(1,2)' })
    })

    // Esc or dismissing the box changes nothing, so nothing is sent
    test('cancelling the box posts nothing', async () => {
        // Setup
        vscodeWindow.showInputBox = sinon.stub().resolves(undefined)
        const { manager, getLastPanel, getWebviewHandler } = createPanelManagerHarness()
        manager.openVariable('x')
        const panel = getLastPanel()
        panel.webview.postMessage.resetHistory()

        // Exercise
        getWebviewHandler(panel)(request)
        await settle()

        // Verify
        const posted = panel.webview.postMessage.getCalls().map((c: sinon.SinonSpyCall) => c.args[0]?.type)
        expect(posted).to.not.include('selectByIndexAccepted')
    })
})

// ── Context menu and clipboard ───────────────────────────────────
// The commands are registered on the vscode mock, so each test captures them with a stub before the
// manager is created.

suite('VariableViewerPanelManager — context menu', () => {
    teardown(() => {
        disposeAllHarnesses()
        sinon.restore()
    })

    function captureCommands (): Map<string, (context: unknown) => void> {
        const commands = new Map<string, (context: unknown) => void>()
        sinon.stub(vscode.commands, 'registerCommand').callsFake((id: string, handler: (context: unknown) => void) => {
            commands.set(id, handler)
            return { dispose () {} }
        })
        return commands
    }

    function postedTypes (panel: { webview: { postMessage: sinon.SinonStub } }): string[] {
        return panel.webview.postMessage.getCalls().map((c: sinon.SinonSpyCall) => c.args[0]?.type)
    }

    // The menu's context names the variable; the command must reach that panel and no other
    test('Copy and Select All post to the panel named in the menu context', () => {
        // Setup
        const commands = captureCommands()
        const { manager, createdPanels } = createPanelManagerHarness()
        manager.openVariable('a')
        manager.openVariable('b')
        const [panelA, panelB] = createdPanels
        panelA.webview.postMessage.resetHistory()
        panelB.webview.postMessage.resetHistory()

        // Exercise
        commands.get('matlab.variableViewer.copy')?.({ webviewSection: 'grid', varName: 'b' })
        commands.get('matlab.variableViewer.selectAll')?.({ webviewSection: 'grid', varName: 'b' })

        // Verify
        expect(postedTypes(panelA)).to.deep.equal([])
        expect(postedTypes(panelB)).to.deep.equal(['copySelection', 'selectAll'])
    })

    // A menu opened on a panel that has since closed must do nothing rather than throw
    test('a menu command for a variable with no panel does nothing', () => {
        // Setup
        const commands = captureCommands()
        const { manager, getLastPanel } = createPanelManagerHarness()
        manager.openVariable('a')
        const panel = getLastPanel()
        panel.webview.postMessage.resetHistory()

        // Exercise
        commands.get('matlab.variableViewer.copy')?.({ webviewSection: 'grid', varName: 'gone' })

        // Verify
        expect(postedTypes(panel)).to.deep.equal([])
    })

    // Copy as Expression reaches the panel it was opened on, which builds the expression
    test('Copy as Expression posts to the panel named in the menu context', () => {
        // Setup
        const commands = captureCommands()
        const { manager, createdPanels } = createPanelManagerHarness()
        manager.openVariable('a')
        manager.openVariable('b')
        const [panelA, panelB] = createdPanels
        panelA.webview.postMessage.resetHistory()
        panelB.webview.postMessage.resetHistory()

        // Exercise
        commands.get('matlab.variableViewer.copyAsExpression')?.({ webviewSection: 'grid', varName: 'a' })

        // Verify
        expect(postedTypes(panelA)).to.deep.equal(['copyExpressionSelection'])
        expect(postedTypes(panelB)).to.deep.equal([])
    })

    // The webview sends cells; the host builds the text with the platform's line ending and writes the clipboard
    test('an instant copy from the webview is written to the VS Code clipboard as tab-separated text', async () => {
        // Setup
        const writeText = sinon.stub(vscode.env.clipboard, 'writeText').resolves()
        const { manager, getLastPanel, getWebviewHandler } = createPanelManagerHarness()
        manager.openVariable('a')

        // Exercise
        getWebviewHandler(getLastPanel())({ type: 'copyCells', varName: 'a', rows: [['1', '2'], ['3', '4']], summary: COPY_SUMMARY })
        await Promise.resolve()

        // Verify
        expect(writeText.calledOnceWithExactly(`1\t2${os.EOL}3\t4`)).to.equal(true)
    })

    // Copy slices go to the copy controller and the clipboard, never to the panel or its cache
    test('a sliced copy requests slices from MATLAB and writes their answer to the clipboard, not to the panel', async () => {
        // Setup
        const writeText = sinon.stub(vscode.env.clipboard, 'writeText').resolves()
        const { manager, getLastPanel, getWebviewHandler, sendRequest, serviceListener } = createPanelManagerHarness()
        manager.openVariable('a')
        const panel = getLastPanel()
        sendRequest.resetHistory()
        panel.webview.postMessage.resetHistory()

        // Exercise
        getWebviewHandler(panel)({ type: 'startCopy', varName: 'a', selection: COPY_SELECTION, estimatedChars: 20, progress: 'immediate', summary: COPY_SUMMARY })
        const request = sendRequest.getCalls().map(c => c.args[0] as { type: string, copyId: number }).find(r => r.type === 'QueryCopyBlock')
        if (request == null) throw new Error('expected a copy slice request')
        serviceListener({ type: 'CopyBlockResponse', varName: 'a', copyId: request.copyId, startRow: 1, startCol: 1, data: [['v1'], ['v2']] })
        for (let i = 0; i < 5; i++) await Promise.resolve()

        // Verify
        expect(writeText.calledOnceWithExactly(`v1${os.EOL}v2`)).to.equal(true)
        expect(postedTypes(panel)).to.not.include('variableResponse')
    })

    // MATLAB copies from a snapshot taken when the copy started, so a change to the variable during the
    // copy can't mix old and new rows; the copy carries on and delivers the data as it was
    test('a change to the variable does not stop its running copy', async () => {
        // Setup
        const writeText = sinon.stub(vscode.env.clipboard, 'writeText').resolves()
        const { manager, getLastPanel, getWebviewHandler, sendRequest, serviceListener } = createPanelManagerHarness()
        manager.openVariable('a')
        sendRequest.resetHistory()
        getWebviewHandler(getLastPanel())({ type: 'startCopy', varName: 'a', selection: COPY_SELECTION, estimatedChars: 20, progress: 'immediate', summary: COPY_SUMMARY })
        const request = sendRequest.getCalls().map(c => c.args[0] as { type: string, copyId: number }).find(r => r.type === 'QueryCopyBlock')
        if (request == null) throw new Error('expected a copy slice request')

        // Exercise
        serviceListener({ type: 'VariableChanged', varName: 'a', className: 'double', size: [2, 1] })
        serviceListener({ type: 'CopyBlockResponse', varName: 'a', copyId: request.copyId, startRow: 1, startCol: 1, data: [['v1'], ['v2']] })
        for (let i = 0; i < 5; i++) await Promise.resolve()

        // Verify
        expect(writeText.calledOnceWithExactly(`v1${os.EOL}v2`)).to.equal(true)
    })

    // The data lives in MATLAB, so closing the panel that started a copy doesn't stop the copy
    test('closing the panel does not stop its running copy', async () => {
        // Setup
        const writeText = sinon.stub(vscode.env.clipboard, 'writeText').resolves()
        const { manager, getLastPanel, getWebviewHandler, sendRequest, serviceListener } = createPanelManagerHarness()
        manager.openVariable('a')
        sendRequest.resetHistory()
        const panel = getLastPanel()
        getWebviewHandler(panel)({ type: 'startCopy', varName: 'a', selection: COPY_SELECTION, estimatedChars: 20, progress: 'immediate', summary: COPY_SUMMARY })
        const request = sendRequest.getCalls().map(c => c.args[0] as { type: string, copyId: number }).find(r => r.type === 'QueryCopyBlock')
        if (request == null) throw new Error('expected a copy slice request')

        // Exercise
        panel.onDidDispose.firstCall.args[0]()
        serviceListener({ type: 'CopyBlockResponse', varName: 'a', copyId: request.copyId, startRow: 1, startCol: 1, data: [['v1'], ['v2']] })
        for (let i = 0; i < 5; i++) await Promise.resolve()

        // Verify
        expect(writeText.calledOnceWithExactly(`v1${os.EOL}v2`)).to.equal(true)
    })

    // With several Workspace browser rows selected, Open Variable must hand the action to the
    // browser, which owns the selection, instead of opening only the right-clicked row
    test('Open Variable from a multi-row Workspace browser selection forwards to the browser', () => {
        // Setup
        const commands = captureCommands()
        const executeCommand = sinon.stub(vscode.commands, 'executeCommand').resolves(undefined)
        const { createdPanels } = createPanelManagerHarness()

        // Exercise
        commands.get('matlab.openVariableViewer')?.({ webviewSection: 'row', varName: 'b', wsbMultiSelect: true, selectedVarNames: ['a', 'b'] })

        // Verify
        expect(executeCommand.calledOnceWith(OPEN_SELECTION_COMMAND)).to.equal(true)
        expect(createdPanels).to.have.length(0)
    })

    // One selected row keeps the existing single-variable path
    test('Open Variable from a single Workspace browser row opens that variable', () => {
        // Setup
        const commands = captureCommands()
        const executeCommand = sinon.stub(vscode.commands, 'executeCommand').resolves(undefined)
        const { createdPanels } = createPanelManagerHarness()

        // Exercise
        commands.get('matlab.openVariableViewer')?.({ webviewSection: 'row', varName: 'b' })

        // Verify
        expect(executeCommand.called).to.equal(false)
        expect(createdPanels).to.have.length(1)
    })
})
