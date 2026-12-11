// Copyright 2026 The MathWorks, Inc.

// Tests for the webview module — drives the real production code against jsdom
// by injecting a mock VsCodeApi via init(). Each test sets up a DOM skeleton,
// exercises the module through handleMessage() and simulated events, then asserts
// against DOM state and captured messages.

import { expect } from 'chai'
import * as sinon from 'sinon'
import { init, handleMessage, resetState, getState } from '../../workspacebrowser/webview'
import { WorkspaceVariable, WorkspaceColumn, WebviewToExt } from '../../workspacebrowser/types'

// ── Helpers ──────────────────────────────────────────────────────

// Captured messages posted to the extension host by the webview
let postedMessages: WebviewToExt[] = []

// Mock VsCodeApi that records messages for assertion
const mockApi = {
    postMessage: (msg: WebviewToExt) => { postedMessages.push(msg) }
}

// Standard columns matching the four workspace browser fields
const testColumns: WorkspaceColumn[] = [
    { name: 'Name', label: 'Name', sortable: true, resizable: true },
    { name: 'Class', label: 'Class', sortable: true, resizable: true },
    { name: 'Size', label: 'Size', sortable: true, resizable: true },
    { name: 'Value', label: 'Value', sortable: false, resizable: true }
]

// Sample workspace variables for testing
const testRows: WorkspaceVariable[] = [
    { name: 'alpha', fields: { Name: 'alpha', Class: 'double', Size: '1x1', Value: '3.14' } },
    { name: 'beta', fields: { Name: 'beta', Class: 'char', Size: '1x5', Value: "'hello'" } },
    { name: 'gamma', fields: { Name: 'gamma', Class: 'struct', Size: '1x1', Value: '1x1 struct' } }
]

// Creates the DOM skeleton that the provider HTML would produce
function setupDOM (): void {
    document.body.dataset.iconsBaseUri = 'test://icons'

    document.body.innerHTML = `
        <div class="wsb-container">
            <div class="wsb-table-wrap">
                <table class="wsb-table">
                    <thead></thead>
                    <tbody></tbody>
                </table>
            </div>
            <div class="wsb-status-bar" style="display:none"></div>
        </div>
    `
}

// Sends columns and data to the webview to populate the table
function populateTable (): void {
    handleMessage({ type: 'setColumns', columns: testColumns })
    handleMessage({ type: 'setData', rows: testRows })
}

// Simulates the two-slow-click flow: first click sets the timestamp,
// clock advances past the edit delay, second click enters edit mode.
// Ticks to 1ms first so Date.now() never returns 0 (used as "no timestamp" sentinel).
function enterEditViaClicks (input: HTMLInputElement, clock: sinon.SinonFakeTimers): void {
    if (clock.now === 0) clock.tick(1)
    input.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    clock.tick(350)
    input.dispatchEvent(new MouseEvent('click', { bubbles: true }))
}

// ── Test Suites ──────────────────────────────────────────────────

suite('webview', () => {
    setup(() => {
        postedMessages = []
        resetState()
        setupDOM()
    })

    teardown(() => {
        resetState()
        document.body.innerHTML = ''
        sinon.restore()
    })

    // ── init ─────────────────────────────────────────────────────
    // The init function is the bootstrap entry point for the webview. It must
    // post a 'ready' message so the extension host knows it can start sending
    // cached data. Without this, the provider would wait indefinitely.

    suite('init', () => {
        test('posts ready message to signal the extension host', () => {
            init(mockApi)
            const readyMsg = postedMessages.find(m => m.type === 'ready')
            expect(readyMsg).to.not.be.undefined
        })
    })

    // ── renderTable ──────────────────────────────────────────────
    // renderTable is the core rendering function that builds the full DOM from
    // module state. These tests verify the structural correctness of the output:
    // header cells, data rows, data-vscode-context attributes (required for
    // native context menus), icon/label layout, value inputs, resize handles,
    // and sort indicators. A regression here would break the entire UI.

    suite('renderTable', () => {
        setup(() => {
            init(mockApi)
            postedMessages = []
        })

        test('builds header row with correct column names', () => {
            populateTable()
            const headers = document.querySelectorAll('.wsb-table thead th')
            expect(headers.length).to.equal(4)
            expect(headers[0].getAttribute('data-col')).to.equal('Name')
            expect(headers[3].getAttribute('data-col')).to.equal('Value')
        })

        test('builds data rows matching the number of variables', () => {
            populateTable()
            const rows = document.querySelectorAll('.wsb-table tbody tr')
            expect(rows.length).to.equal(3)
        })

        test('sets data-vscode-context on header cells for context menu', () => {
            populateTable()
            const th = document.querySelector('th[data-col="Name"]') as HTMLTableCellElement
            const context = JSON.parse(th.getAttribute('data-vscode-context') ?? '{}')
            expect(context.webviewSection).to.equal('header')
            expect(context.columnName).to.equal('Name')
            expect(context.preventDefaultContextMenuItems).to.equal(true)
        })

        test('sets data-vscode-context on data rows for context menu', () => {
            populateTable()
            const tr = document.querySelector('tr[data-var="alpha"]') as HTMLTableRowElement
            const context = JSON.parse(tr.getAttribute('data-vscode-context') ?? '{}')
            expect(context.webviewSection).to.equal('row')
            expect(context.varName).to.equal('alpha')
            expect(context.preventDefaultContextMenuItems).to.equal(true)
        })

        test('renders header when columns arrive but no data rows exist yet', () => {
            handleMessage({ type: 'setColumns', columns: testColumns })
            const headers = document.querySelectorAll('.wsb-table thead th')
            expect(headers.length).to.equal(4)
            const dataRows = document.querySelectorAll('.wsb-table tbody tr')
            expect(dataRows.length).to.equal(0)
        })

        test('Name column contains icon image and name input', () => {
            populateTable()
            const nameCell = document.querySelector('tr[data-var="alpha"] td[data-col="Name"]') as HTMLTableCellElement
            const img = nameCell.querySelector('.wsb-icon') as HTMLImageElement
            const input = nameCell.querySelector('.wsb-name-input') as HTMLInputElement
            expect(img).to.not.be.null
            expect(input).to.not.be.null
            expect(input.value).to.equal('alpha')
            expect(input.readOnly).to.be.true
        })

        test('Value column contains a readonly input that becomes editable on two slow clicks', () => {
            populateTable()
            const clock = sinon.useFakeTimers()
            const input = document.querySelector('tr[data-var="alpha"] .wsb-value-input') as HTMLInputElement
            expect(input).to.not.be.null
            expect(input.value).to.equal('3.14')
            expect(input.readOnly).to.be.true

            enterEditViaClicks(input, clock)
            expect(input.readOnly).to.be.false
            clock.restore()
        })

        test('resizer divs are appended to resizable header cells', () => {
            populateTable()
            const resizers = document.querySelectorAll('.wsb-resizer')
            // All 4 columns are resizable in our test data
            expect(resizers.length).to.equal(4)
        })

        test('sort indicator is shown on the sorted column', () => {
            handleMessage({ type: 'setColumns', columns: testColumns })
            handleMessage({ type: 'setState', state: { sortColumn: 'Name', sortDirection: 'asc' } })
            handleMessage({ type: 'setData', rows: testRows })

            const nameTh = document.querySelector('th[data-col="Name"]') as HTMLTableCellElement
            expect(nameTh.classList.contains('wsb-sorted')).to.be.true
            const sortIcon = nameTh.querySelector('.wsb-sort-icon') as HTMLSpanElement
            expect(sortIcon.textContent).to.include('▲')
        })

        test('applies persisted column widths from state', () => {
            handleMessage({ type: 'setColumns', columns: testColumns })
            handleMessage({ type: 'setState', state: { columnWidths: { Name: 120 } } })
            handleMessage({ type: 'setData', rows: testRows })

            const nameTh = document.querySelector('th[data-col="Name"]') as HTMLTableCellElement
            expect(nameTh.style.width).to.equal('120px')
            expect(nameTh.classList.contains('wsb-manually-resized')).to.be.true
        })

        test('does not render rows when no columns are set', () => {
            handleMessage({ type: 'setData', rows: testRows })
            const rows = document.querySelectorAll('.wsb-table tbody tr')
            expect(rows.length).to.equal(0)
        })
    })

    // ── Row selection ────────────────────────────────────────────
    // Row selection drives the context menu — the selected variable is the
    // target of the "Edit Value" action. The wsb-selected class also provides
    // visual feedback. These tests ensure single-selection semantics: clicking
    // a new row must deselect the previous one.

    suite('row selection', () => {
        setup(() => {
            init(mockApi)
            populateTable()
            postedMessages = []
        })

        test('clicking a row adds wsb-selected class', () => {
            const tr = document.querySelector('tr[data-var="alpha"]') as HTMLTableRowElement
            tr.click()
            expect(tr.classList.contains('wsb-selected')).to.be.true
        })

        test('clicking a different row moves the selection', () => {
            const tr1 = document.querySelector('tr[data-var="alpha"]') as HTMLTableRowElement
            const tr2 = document.querySelector('tr[data-var="beta"]') as HTMLTableRowElement
            tr1.click()
            tr2.click()
            expect(tr1.classList.contains('wsb-selected')).to.be.false
            expect(tr2.classList.contains('wsb-selected')).to.be.true
        })

        test('records the selected name in module state', () => {
            const tr = document.querySelector('tr[data-var="gamma"]') as HTMLTableRowElement
            tr.click()
            expect(getState().selectedNames).to.deep.equal(['gamma'])
        })
    })

    // ── Sort interaction ─────────────────────────────────────────
    // Header clicks toggle column sorting with instant feedback (no server
    // round-trip). The sort state must be persisted via stateChanged so it
    // survives webview disposal. Non-sortable columns (Value) must be no-ops
    // because the server cannot sort by computed display values.

    suite('sort interaction via header click', () => {
        setup(() => {
            init(mockApi)
            populateTable()
            postedMessages = []
        })

        test('clicking a sortable header sets sort column and posts stateChanged', () => {
            const nameTh = document.querySelector('th[data-col="Name"]') as HTMLTableCellElement
            nameTh.click()
            expect(getState().sortColumn).to.equal('Name')
            expect(getState().sortDirection).to.equal('asc')

            const stateMsg = postedMessages.find(m => m.type === 'stateChanged')
            expect(stateMsg).to.not.be.undefined
        })

        test('clicking the same header again toggles direction to desc', () => {
            // Re-query after first click because renderTable() rebuilds the DOM
            const nameTh1 = document.querySelector('th[data-col="Name"]') as HTMLTableCellElement
            nameTh1.click()
            const nameTh2 = document.querySelector('th[data-col="Name"]') as HTMLTableCellElement
            nameTh2.click()
            expect(getState().sortDirection).to.equal('desc')
        })

        test('clicking a non-sortable header (Value) does not change sort state', () => {
            const valueTh = document.querySelector('th[data-col="Value"]') as HTMLTableCellElement
            valueTh.click()
            expect(getState().sortColumn).to.equal('')
        })
    })

    // ── Value editing ────────────────────────────────────────────
    // Inline value editing lets users assign new values to MATLAB variables
    // directly from the workspace browser. The edit flow must:
    // - Require two slow clicks to enter edit mode (double-click opens Variable Viewer)
    // - Only post editValue when the value actually changed (avoid no-op fevals)
    // - Support Escape to revert without committing
    // - Return to readonly on blur
    // A bug here would cause silent data loss or unnecessary server traffic.

    suite('value editing', () => {
        let clock: sinon.SinonFakeTimers

        setup(() => {
            clock = sinon.useFakeTimers()
            init(mockApi)
            populateTable()
            postedMessages = []
        })

        teardown(() => {
            clock.restore()
        })

        test('two slow clicks enter edit mode then blur with changed value posts editValue', () => {
            const input = document.querySelector('tr[data-var="alpha"] .wsb-value-input') as HTMLInputElement
            enterEditViaClicks(input, clock)
            expect(input.readOnly).to.be.false

            input.value = '42'
            input.blur()

            expect(input.readOnly).to.be.true
            const editMsg = postedMessages.find(m => m.type === 'editValue')
            expect(editMsg).to.not.be.undefined
            if (editMsg != null && editMsg.type === 'editValue') {
                expect(editMsg.variable).to.equal('alpha')
                expect(editMsg.newValue).to.equal('42')
            }
        })

        test('blur with unchanged value does not post editValue', () => {
            const input = document.querySelector('tr[data-var="alpha"] .wsb-value-input') as HTMLInputElement
            enterEditViaClicks(input, clock)
            input.blur()

            const editMsg = postedMessages.find(m => m.type === 'editValue')
            expect(editMsg).to.be.undefined
        })

        test('Escape key reverts the value to original', () => {
            const input = document.querySelector('tr[data-var="alpha"] .wsb-value-input') as HTMLInputElement
            enterEditViaClicks(input, clock)
            input.value = '999'
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
            expect(input.value).to.equal('3.14')
        })
    })

    // ── Error display ────────────────────────────────────────────
    // When an feval operation fails (e.g. invalid assignment syntax), the error
    // must be shown inline at the element the user was interacting with, not as
    // a modal dialog. For editValue errors, the input must revert to the original
    // value and show a transient red border so the user sees the failure without
    // losing their place in the table.

    suite('error display', () => {
        let clock: sinon.SinonFakeTimers

        setup(() => {
            clock = sinon.useFakeTimers()
            init(mockApi)
            populateTable()
            postedMessages = []
        })

        teardown(() => {
            clock.restore()
        })

        test('editValue error reverts input and applies error class', () => {
            const input = document.querySelector('tr[data-var="alpha"] .wsb-value-input') as HTMLInputElement
            enterEditViaClicks(input, clock)
            input.dataset.originalValue = '3.14'
            input.value = 'bad_value'

            handleMessage({
                type: 'operationError',
                operation: 'editValue',
                variable: 'alpha',
                message: 'Error'
            })

            expect(input.value).to.equal('3.14')
            expect(input.classList.contains('wsb-value-error')).to.be.true

            // Error class is removed after 2 seconds
            clock.tick(2000)
            expect(input.classList.contains('wsb-value-error')).to.be.false
        })
    })

    // ── Name editing (rename) ───────────────────────────────────
    // Inline name editing lets users rename MATLAB variables directly from the
    // workspace browser. Like value editing, it requires two slow clicks to enter
    // edit mode and validates against duplicate names client-side.

    suite('name editing', () => {
        let clock: sinon.SinonFakeTimers

        setup(() => {
            clock = sinon.useFakeTimers()
            init(mockApi)
            populateTable()
            postedMessages = []
        })

        teardown(() => {
            clock.restore()
        })

        test('two slow clicks enter edit mode then blur with changed name posts renameVariable', () => {
            const input = document.querySelector('tr[data-var="alpha"] .wsb-name-input') as HTMLInputElement
            enterEditViaClicks(input, clock)
            expect(input.readOnly).to.be.false

            input.value = 'delta'
            input.blur()

            expect(input.readOnly).to.be.true
            const renameMsg = postedMessages.find(m => m.type === 'renameVariable')
            expect(renameMsg).to.not.be.undefined
            if (renameMsg != null && renameMsg.type === 'renameVariable') {
                expect(renameMsg.variable).to.equal('alpha')
                expect(renameMsg.newName).to.equal('delta')
            }
        })

        test('blur with unchanged name does not post renameVariable', () => {
            const input = document.querySelector('tr[data-var="alpha"] .wsb-name-input') as HTMLInputElement
            enterEditViaClicks(input, clock)
            input.blur()

            const renameMsg = postedMessages.find(m => m.type === 'renameVariable')
            expect(renameMsg).to.be.undefined
        })

        test('Escape key reverts the name to original', () => {
            const input = document.querySelector('tr[data-var="alpha"] .wsb-name-input') as HTMLInputElement
            enterEditViaClicks(input, clock)
            input.value = 'newname'
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
            expect(input.value).to.equal('alpha')
        })

        test('duplicate name posts renameVariable to extension for server-side validation', () => {
            const input = document.querySelector('tr[data-var="alpha"] .wsb-name-input') as HTMLInputElement
            enterEditViaClicks(input, clock)
            input.value = 'beta'
            input.blur()

            const renameMsg = postedMessages.find(m => m.type === 'renameVariable')
            expect(renameMsg).to.not.be.undefined
        })

        test('rename operationError reverts name input and applies error class', () => {
            const input = document.querySelector('tr[data-var="alpha"] .wsb-name-input') as HTMLInputElement
            enterEditViaClicks(input, clock)
            input.dataset.originalValue = 'alpha'
            input.value = 'badname'

            handleMessage({
                type: 'operationError',
                operation: 'rename',
                variable: 'alpha',
                message: 'Error'
            })

            expect(input.value).to.equal('alpha')
            expect(input.classList.contains('wsb-value-error')).to.be.true
        })
    })

    // ── Incremental patching ─────────────────────────────────────
    // When the server sends updated data and the row set is structurally unchanged
    // (same variable names, same count), individual cells are patched in place
    // rather than rebuilding the entire table. This preserves the user's active
    // edit state, tooltip hover, and selection without coordination logic.
    // If the row set changes structurally (added/removed/renamed variables),
    // patching must fall back to a full rebuild to avoid stale DOM nodes.

    suite('incremental DOM patching', () => {
        setup(() => {
            init(mockApi)
            populateTable()
            postedMessages = []
        })

        test('patches cell values in place when row set is unchanged', () => {
            // Send updated data with same variable names but different values
            const updatedRows: WorkspaceVariable[] = [
                { name: 'alpha', fields: { Name: 'alpha', Class: 'double', Size: '1x1', Value: '6.28' } },
                { name: 'beta', fields: { Name: 'beta', Class: 'char', Size: '1x5', Value: "'world'" } },
                { name: 'gamma', fields: { Name: 'gamma', Class: 'struct', Size: '1x1', Value: '1x1 struct' } }
            ]
            handleMessage({ type: 'setData', rows: updatedRows })

            const input = document.querySelector('tr[data-var="alpha"] .wsb-value-input') as HTMLInputElement
            expect(input.value).to.equal('6.28')
        })

        test('falls back to full rebuild when row count changes', () => {
            const fewerRows: WorkspaceVariable[] = [
                { name: 'alpha', fields: { Name: 'alpha', Class: 'double', Size: '1x1', Value: '3.14' } }
            ]
            handleMessage({ type: 'setData', rows: fewerRows })

            const rows = document.querySelectorAll('.wsb-table tbody tr')
            expect(rows.length).to.equal(1)
        })

        test('falls back to full rebuild when variable names change', () => {
            const renamedRows: WorkspaceVariable[] = [
                { name: 'delta', fields: { Name: 'delta', Class: 'double', Size: '1x1', Value: '1.0' } },
                { name: 'beta', fields: { Name: 'beta', Class: 'char', Size: '1x5', Value: "'hello'" } },
                { name: 'gamma', fields: { Name: 'gamma', Class: 'struct', Size: '1x1', Value: '1x1 struct' } }
            ]
            handleMessage({ type: 'setData', rows: renamedRows })

            const firstRow = document.querySelector('.wsb-table tbody tr') as HTMLTableRowElement
            expect(firstRow.getAttribute('data-var')).to.not.be.null
        })
    })

    // ── State application ────────────────────────────────────────
    // UI state (column widths, sort preferences) is persisted to workspaceState
    // and sent back to the webview on 'ready'. These tests ensure that the
    // webview correctly applies restored state so column widths and sort order
    // survive webview disposal and MATLAB reconnection.

    suite('state application', () => {
        setup(() => {
            init(mockApi)
        })

        test('setState message applies sort column and direction', () => {
            handleMessage({ type: 'setColumns', columns: testColumns })
            handleMessage({ type: 'setState', state: { sortColumn: 'Class', sortDirection: 'desc' } })
            handleMessage({ type: 'setData', rows: testRows })

            const state = getState()
            expect(state.sortColumn).to.equal('Class')
            expect(state.sortDirection).to.equal('desc')
        })

        test('setState message applies column widths', () => {
            handleMessage({ type: 'setColumns', columns: testColumns })
            handleMessage({ type: 'setState', state: { columnWidths: { Size: 100 } } })
            handleMessage({ type: 'setData', rows: testRows })

            expect(getState().columnWidths).to.deep.include({ Size: 100 })
        })
    })

    // ── Truncation status ────────────────────────────────────────
    suite('truncation status', () => {
        setup(() => {
            init(mockApi)
            postedMessages = []
        })

        test('renders truncation status text and change-limit link', () => {
            handleMessage({ type: 'setTruncationInfo', displayedCount: 500, totalCount: 600 })

            const statusBar = document.querySelector('.wsb-status-bar') as HTMLElement
            const link = statusBar.querySelector('.wsb-status-link') as HTMLAnchorElement

            expect(statusBar.style.display).to.equal('block')
            expect(statusBar.textContent).to.equal('Showing 500 of 600 variables. Change limit')
            expect(link.textContent).to.equal('Change limit')
        })

        test('clicking change-limit link posts openMaxVariablesSetting', () => {
            handleMessage({ type: 'setTruncationInfo', displayedCount: 500, totalCount: 600 })

            const link = document.querySelector('.wsb-status-link') as HTMLAnchorElement
            link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))

            expect(postedMessages).to.deep.include({ type: 'openMaxVariablesSetting' })
        })

        test('hides truncation status when all variables are displayed', () => {
            handleMessage({ type: 'setTruncationInfo', displayedCount: 600, totalCount: 600 })

            const statusBar = document.querySelector('.wsb-status-bar') as HTMLElement
            expect(statusBar.style.display).to.equal('none')
        })
    })

    // ── Context menu sort ────────────────────────────────────────
    // VS Code native context menus dispatch sort commands via the extension host,
    // which posts sortFromContextMenu to the webview. This is a separate code
    // path from header clicks and must also update sort state, re-render, and
    // persist the change. Without this, context menu sort items would appear
    // to do nothing.

    suite('context menu sort', () => {
        setup(() => {
            init(mockApi)
            populateTable()
            postedMessages = []
        })

        test('sortFromContextMenu updates sort state and re-renders', () => {
            handleMessage({ type: 'sortFromContextMenu', column: 'Size', direction: 'desc' })

            const state = getState()
            expect(state.sortColumn).to.equal('Size')
            expect(state.sortDirection).to.equal('desc')

            // Should post stateChanged to persist the sort preference
            const stateMsg = postedMessages.find(m => m.type === 'stateChanged')
            expect(stateMsg).to.not.be.undefined
        })
    })

    // ── Delete key ──────────────────────────────────────────────────
    // The Delete key should trigger variable deletion when a row is selected
    // and no input is in edit mode. This mirrors the context menu delete flow
    // and must not interfere with text editing in name/value inputs.

    suite('delete key', () => {
        let clock: sinon.SinonFakeTimers

        setup(() => {
            clock = sinon.useFakeTimers()
            init(mockApi)
            populateTable()
            postedMessages = []
        })

        teardown(() => {
            clock.restore()
        })

        test('pressing Delete with a selected row posts deleteVariables message', () => {
            const tr = document.querySelector('tr[data-var="alpha"]') as HTMLTableRowElement
            tr.click()
            postedMessages = []

            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))

            const deleteMsg = postedMessages.find(m => m.type === 'deleteVariables')
            expect(deleteMsg).to.not.be.undefined
            if (deleteMsg != null && deleteMsg.type === 'deleteVariables') {
                expect(deleteMsg.variables).to.deep.equal(['alpha'])
            }
        })

        test('pressing Delete with no selected row does nothing', () => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))

            const deleteMsg = postedMessages.find(m => m.type === 'deleteVariables')
            expect(deleteMsg).to.be.undefined
        })

        test('pressing Delete while editing a name input does not post deleteVariables', () => {
            const tr = document.querySelector('tr[data-var="alpha"]') as HTMLTableRowElement
            tr.click()

            // Enter edit mode on the name input via two slow clicks
            const nameInput = document.querySelector('tr[data-var="alpha"] .wsb-name-input') as HTMLInputElement
            enterEditViaClicks(nameInput, clock)
            expect(nameInput.readOnly).to.be.false
            nameInput.focus()
            postedMessages = []

            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))

            const deleteMsg = postedMessages.find(m => m.type === 'deleteVariables')
            expect(deleteMsg).to.be.undefined
        })

        test('pressing Delete while editing a value input does not post deleteVariables', () => {
            const tr = document.querySelector('tr[data-var="alpha"]') as HTMLTableRowElement
            tr.click()

            // Enter edit mode on the value input via two slow clicks
            const valueInput = document.querySelector('tr[data-var="alpha"] .wsb-value-input') as HTMLInputElement
            enterEditViaClicks(valueInput, clock)
            expect(valueInput.readOnly).to.be.false
            valueInput.focus()
            postedMessages = []

            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))

            const deleteMsg = postedMessages.find(m => m.type === 'deleteVariables')
            expect(deleteMsg).to.be.undefined
        })

        test('pressing Delete with a readonly input focused posts deleteVariables', () => {
            const tr = document.querySelector('tr[data-var="beta"]') as HTMLTableRowElement
            tr.click()

            // Focus a readonly text input (Class/Size column)
            const textInput = document.querySelector('tr[data-var="beta"] .wsb-text-input') as HTMLInputElement
            textInput.focus()
            postedMessages = []

            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))

            const deleteMsg = postedMessages.find(m => m.type === 'deleteVariables')
            expect(deleteMsg).to.not.be.undefined
            if (deleteMsg != null && deleteMsg.type === 'deleteVariables') {
                expect(deleteMsg.variables).to.deep.equal(['beta'])
            }
        })

        test('pressing Backspace does not trigger delete', () => {
            const tr = document.querySelector('tr[data-var="alpha"]') as HTMLTableRowElement
            tr.click()
            postedMessages = []

            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }))

            const deleteMsg = postedMessages.find(m => m.type === 'deleteVariables')
            expect(deleteMsg).to.be.undefined
        })

        test('pressing other keys does not trigger delete', () => {
            const tr = document.querySelector('tr[data-var="alpha"]') as HTMLTableRowElement
            tr.click()
            postedMessages = []

            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))

            const deleteMsg = postedMessages.find(m => m.type === 'deleteVariables')
            expect(deleteMsg).to.be.undefined
        })
    })

    // ── Arrow key navigation ────────────────────────────────────────
    // Arrow keys provide cell-based grid navigation. Up/Down move to the same
    // column in adjacent rows. Left/Right move between columns in the same row.
    // Navigation is blocked when an input is in edit mode.

    suite('arrow key navigation', () => {
        setup(() => {
            init(mockApi)
            populateTable()
            postedMessages = []
        })

        test('ArrowDown with no focus selects the first row, first column', () => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))

            const state = getState()
            expect(state.selectedNames).to.deep.equal(['alpha'])
        })

        test('ArrowUp with no focus selects the first row', () => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))

            const state = getState()
            expect(state.selectedNames).to.deep.equal(['alpha'])
        })

        test('ArrowDown moves focus to same column in next row', () => {
            const nameInput = document.querySelector('tr[data-var="alpha"] .wsb-name-input') as HTMLInputElement
            nameInput.focus()

            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))

            const state = getState()
            expect(state.selectedNames).to.deep.equal(['beta'])
            const focused = document.activeElement as HTMLElement
            expect(focused.closest('tr')?.getAttribute('data-var')).to.equal('beta')
        })

        test('ArrowUp moves focus to same column in previous row', () => {
            const nameInput = document.querySelector('tr[data-var="beta"] .wsb-name-input') as HTMLInputElement
            nameInput.focus()

            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))

            const state = getState()
            expect(state.selectedNames).to.deep.equal(['alpha'])
            const focused = document.activeElement as HTMLInputElement
            expect(focused.closest('tr')?.getAttribute('data-var')).to.equal('alpha')
        })

        test('ArrowDown on the last row is a no-op', () => {
            const input = document.querySelector('tr[data-var="gamma"] .wsb-name-input') as HTMLInputElement
            input.focus()

            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))

            const state = getState()
            expect(state.selectedNames).to.deep.equal(['gamma'])
        })

        test('ArrowUp on the first row is a no-op', () => {
            const input = document.querySelector('tr[data-var="alpha"] .wsb-name-input') as HTMLInputElement
            input.focus()

            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))

            const state = getState()
            expect(state.selectedNames).to.deep.equal(['alpha'])
        })

        test('ArrowRight moves focus to next column in same row', () => {
            const nameInput = document.querySelector('tr[data-var="alpha"] .wsb-name-input') as HTMLInputElement
            nameInput.focus()

            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))

            const focused = document.activeElement as HTMLInputElement
            expect(focused.closest('td')?.getAttribute('data-col')).to.equal('Class')
        })

        test('ArrowLeft moves focus to previous column in same row', () => {
            const valueInput = document.querySelector('tr[data-var="alpha"] .wsb-value-input') as HTMLInputElement
            valueInput.focus()

            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))

            const focused = document.activeElement as HTMLInputElement
            expect(focused.closest('td')?.getAttribute('data-col')).to.equal('Size')
        })

        test('ArrowRight on the last column is a no-op', () => {
            const valueInput = document.querySelector('tr[data-var="alpha"] .wsb-value-input') as HTMLInputElement
            valueInput.focus()

            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))

            const focused = document.activeElement as HTMLInputElement
            expect(focused.closest('td')?.getAttribute('data-col')).to.equal('Value')
        })

        test('ArrowLeft on the first column is a no-op', () => {
            const nameInput = document.querySelector('tr[data-var="alpha"] .wsb-name-input') as HTMLInputElement
            nameInput.focus()

            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))

            const focused = document.activeElement as HTMLInputElement
            expect(focused.closest('td')?.getAttribute('data-col')).to.equal('Name')
        })

        test('Arrow keys while editing do not move focus', () => {
            const clock = sinon.useFakeTimers()
            const valueInput = document.querySelector('tr[data-var="alpha"] .wsb-value-input') as HTMLInputElement
            enterEditViaClicks(valueInput, clock)
            valueInput.focus()
            expect(valueInput.readOnly).to.be.false

            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))

            const state = getState()
            expect(state.selectedNames).to.deep.equal(['alpha'])
            expect(document.activeElement).to.equal(valueInput)
            clock.restore()
        })
    })

    // ── Enter key (edit focused cell) ───────────────────────────────
    // Enter activates edit mode on whichever editable cell (Name or Value)
    // is currently focused. Non-editable cells (Class, Size) are ignored.
    // Blocked during active editing via the noInputEditing guard.

    suite('Enter key (edit focused cell)', () => {
        setup(() => {
            init(mockApi)
            populateTable()
            postedMessages = []
        })

        test('Enter on a focused readonly Name input enters edit mode', () => {
            const nameInput = document.querySelector('tr[data-var="alpha"] .wsb-name-input') as HTMLInputElement
            nameInput.focus()

            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))

            expect(nameInput.readOnly).to.be.false
        })

        test('Enter on a focused readonly Value input enters edit mode', () => {
            const valueInput = document.querySelector('tr[data-var="alpha"] .wsb-value-input') as HTMLInputElement
            valueInput.focus()

            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))

            expect(valueInput.readOnly).to.be.false
        })

        test('Enter on a focused Class/Size input is a no-op', () => {
            const textInput = document.querySelector('tr[data-var="alpha"] .wsb-text-input') as HTMLInputElement
            textInput.focus()

            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))

            expect(textInput.readOnly).to.be.true
        })

        test('Enter with no focus is a no-op', () => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))

            const inputs = document.querySelectorAll<HTMLInputElement>('.wsb-value-input, .wsb-name-input')
            for (const input of inputs) {
                expect(input.readOnly).to.be.true
            }
        })

        test('Enter while editing does not bubble to re-enter edit mode', () => {
            const clock = sinon.useFakeTimers()
            const valueInput = document.querySelector('tr[data-var="alpha"] .wsb-value-input') as HTMLInputElement
            enterEditViaClicks(valueInput, clock)
            valueInput.focus()
            expect(valueInput.readOnly).to.be.false
            clock.restore()

            // Simulate the input's own keydown handler dispatching Enter with stopPropagation
            const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
            valueInput.dispatchEvent(event)

            // After the input handler blurs, the input should be readonly and NOT re-enter edit mode
            expect(valueInput.readOnly).to.be.true
        })
    })

    // ── F2 key (rename) ─────────────────────────────────────────────
    // F2 always enters edit mode on the Name input of the selected row,
    // regardless of which cell is focused. Blocked during active editing.

    suite('F2 key (rename)', () => {
        setup(() => {
            init(mockApi)
            populateTable()
            postedMessages = []
        })

        test('F2 with a selected row enters edit mode on the name input', () => {
            const nameInput = document.querySelector('tr[data-var="alpha"] .wsb-name-input') as HTMLInputElement
            nameInput.focus()

            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true }))

            expect(nameInput.readOnly).to.be.false
        })

        test('F2 with no selected row is a no-op', () => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true }))

            const inputs = document.querySelectorAll<HTMLInputElement>('.wsb-name-input')
            for (const input of inputs) {
                expect(input.readOnly).to.be.true
            }
        })

        test('F2 while editing a value input does not trigger rename', () => {
            const clock = sinon.useFakeTimers()
            const valueInput = document.querySelector('tr[data-var="alpha"] .wsb-value-input') as HTMLInputElement
            enterEditViaClicks(valueInput, clock)
            valueInput.focus()

            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true }))

            const nameInput = document.querySelector('tr[data-var="alpha"] .wsb-name-input') as HTMLInputElement
            expect(nameInput.readOnly).to.be.true
            clock.restore()
        })

        test('F2 while editing a name input does not re-trigger edit mode', () => {
            const clock = sinon.useFakeTimers()
            const nameInput = document.querySelector('tr[data-var="alpha"] .wsb-name-input') as HTMLInputElement
            enterEditViaClicks(nameInput, clock)
            nameInput.focus()

            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true }))

            // Guard blocks; input remains in edit mode
            expect(nameInput.readOnly).to.be.false
            clock.restore()
        })
    })

    // ── Multi-row selection ──
    // Rows are selected by name; focus and selection are separate. These tests drive the real
    // module through keys, clicks and host messages, and check the DOM, the menu context on
    // <tbody> and the messages posted to the host.

    suite('multi-row selection', () => {
        let writeText: sinon.SinonStub

        function row (name: string): HTMLTableRowElement {
            return document.querySelector(`tr[data-var="${name}"]`) as HTMLTableRowElement
        }

        function press (key: string, modifiers: KeyboardEventInit): void {
            document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...modifiers }))
        }

        function clickRow (name: string, modifiers: MouseEventInit): void {
            row(name).dispatchEvent(new MouseEvent('click', { bubbles: true, ...modifiers }))
        }

        function menuContext (): Record<string, unknown> {
            const tbody = document.querySelector('.wsb-table tbody') as HTMLElement
            return JSON.parse(tbody.getAttribute('data-vscode-context') ?? '{}')
        }

        function statusLinks (): HTMLAnchorElement[] {
            return Array.from(document.querySelectorAll<HTMLAnchorElement>('.wsb-status-bar .wsb-status-link'))
        }

        setup(() => {
            const container = document.querySelector('.wsb-container') as HTMLElement
            const statusBar = document.createElement('div')
            statusBar.className = 'wsb-status-bar'
            statusBar.style.display = 'none'
            container.appendChild(statusBar)
            writeText = sinon.stub().resolves()
            Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
            init(mockApi)
            populateTable()
            postedMessages = []
        })

        teardown(() => {
            Reflect.deleteProperty(navigator, 'clipboard')
        })

        // Shift+Down extends from the anchor, and every selected row reports aria-selected
        test('Shift+ArrowDown extends the selection from the anchor', () => {
            clickRow('alpha', {})
            press('ArrowDown', { shiftKey: true })
            press('ArrowDown', { shiftKey: true })

            expect(getState().selectedNames).to.deep.equal(['alpha', 'beta', 'gamma'])
            expect(row('alpha').getAttribute('aria-selected')).to.equal('true')
            expect(row('gamma').classList.contains('wsb-selected')).to.equal(true)
        })

        // Ctrl+Down moves the caret without changing the selection
        test('Ctrl+ArrowDown moves focus without changing the selection', () => {
            clickRow('alpha', {})
            press('ArrowDown', { ctrlKey: true })

            expect(getState().selectedNames).to.deep.equal(['alpha'])
            expect(getState().activeVarName).to.equal('beta')
            expect(document.activeElement?.closest('tr')).to.equal(row('beta'))
        })

        // Ctrl+Space toggles the focused row, so the keyboard can build a non-contiguous selection
        test('Ctrl+Space toggles the focused row', () => {
            clickRow('alpha', {})
            press('ArrowDown', { ctrlKey: true })
            press('ArrowDown', { ctrlKey: true })
            press(' ', { ctrlKey: true })

            expect(getState().selectedNames).to.deep.equal(['alpha', 'gamma'])
        })

        // Ctrl+click toggles one row; Shift+click selects the range from the anchor
        test('Ctrl+click toggles and Shift+click selects a range', () => {
            clickRow('gamma', {})
            clickRow('alpha', { ctrlKey: true })
            expect(getState().selectedNames).to.deep.equal(['alpha', 'gamma'])

            clickRow('beta', { shiftKey: true })
            expect(getState().selectedNames).to.deep.equal(['alpha', 'beta'])
        })

        // A Ctrl+click that deselects the last selected row moves focus to it. The focus handler
        // selects a row only when focus enters from outside the rows, so it must not re-select it here
        test('Ctrl+click can deselect the last selected row', () => {
            clickRow('alpha', {})
            clickRow('beta', { ctrlKey: true })
            clickRow('beta', { ctrlKey: true })
            clickRow('alpha', { ctrlKey: true })

            expect(getState().selectedNames).to.deep.equal([])
        })

        // Focus coming from outside the rows (here a column header) must not re-select a row that a
        // Ctrl+click just deselected; the click's own decision stands
        test('Ctrl+click can deselect the last selected row when focus was on a column header', () => {
            clickRow('alpha', {})
            const header = document.querySelector<HTMLElement>('.wsb-table thead th')
            header?.focus()
            clickRow('alpha', { ctrlKey: true })

            expect(document.activeElement?.closest('tr')).to.equal(row('alpha'))
            expect(getState().selectedNames).to.deep.equal([])
        })

        // Names only, tab-separated, in display order rather than click order
        test('Ctrl+C copies the selected names tab-separated in display order', () => {
            clickRow('gamma', {})
            clickRow('alpha', { ctrlKey: true })
            press('c', { ctrlKey: true })

            expect(writeText.calledOnceWith('alpha\tgamma')).to.equal(true)
        })

        // Ctrl+A selects every shown row; then with one row selected, its name is copied with no separator
        test('Ctrl+A selects every shown row and a single selection copies just the name', () => {
            press('a', { ctrlKey: true })
            expect(getState().selectedNames).to.deep.equal(['alpha', 'beta', 'gamma'])

            clickRow('beta', {})
            press('c', { ctrlKey: true })
            expect(writeText.calledOnceWith('beta')).to.equal(true)
        })

        // One message carries every selected name, so the host can confirm once and clear once
        test('Delete posts every selected name in display order', () => {
            clickRow('gamma', {})
            clickRow('alpha', { ctrlKey: true })
            press('Delete', {})

            const msg = postedMessages.find(m => m.type === 'deleteVariables')
            expect(msg).to.deep.equal({ type: 'deleteVariables', variables: ['alpha', 'gamma'] })
        })

        // Opens go top to bottom, in display order rather than click order
        test('Ctrl+D posts every selected name in display order', () => {
            clickRow('gamma', {})
            clickRow('beta', { ctrlKey: true })
            press('d', { ctrlKey: true })

            const msg = postedMessages.find(m => m.type === 'openVariables')
            expect(msg).to.deep.equal({ type: 'openVariables', variables: ['beta', 'gamma'] })
        })

        // F2 and Enter do nothing with several selected, because rename and edit need one variable
        test('F2 and Enter do not start editing while several rows are selected', () => {
            clickRow('alpha', {})
            clickRow('beta', { ctrlKey: true })
            press('F2', {})
            press('Enter', {})

            const inputs = document.querySelectorAll<HTMLInputElement>('.wsb-name-input, .wsb-value-input')
            for (const input of Array.from(inputs)) {
                expect(input.readOnly).to.equal(true)
            }
        })

        // Fallback: the context menu's Edit Value is ignored too, in case VS Code didn't grey the item out
        test('focusValueInput is ignored while several rows are selected', () => {
            clickRow('alpha', {})
            clickRow('beta', { ctrlKey: true })
            handleMessage({ type: 'focusValueInput', variable: 'alpha' })

            const input = row('alpha').querySelector('.wsb-value-input') as HTMLInputElement
            expect(input.readOnly).to.equal(true)
        })

        // The menu's enablement and Delete read the selection from <tbody>'s context;
        // one row leaves it empty so the single-variable menu is unchanged
        test('the menu context carries the selection only when several rows are selected', () => {
            clickRow('alpha', {})
            expect(menuContext()).to.deep.equal({})

            clickRow('gamma', { ctrlKey: true })
            expect(menuContext()).to.deep.equal({ wsbMultiSelect: true, selectedVarNames: ['alpha', 'gamma'] })
        })

        // A re-sort from the host keeps the same variables selected
        test('a re-sorted refresh keeps the selected names', () => {
            clickRow('alpha', {})
            clickRow('gamma', { ctrlKey: true })
            handleMessage({ type: 'setData', rows: [testRows[2], testRows[1], testRows[0]] })

            expect(getState().selectedNames).to.deep.equal(['gamma', 'alpha'])
            expect(row('beta').getAttribute('aria-selected')).to.equal('false')
        })

        // After a multi-delete the row now at the first deleted position is focused and selected
        test('after a delete, focus and selection move to the row in the first deleted position', () => {
            clickRow('alpha', {})
            clickRow('beta', { ctrlKey: true })
            press('Delete', {})
            handleMessage({ type: 'setData', rows: [testRows[2]] })

            expect(getState().selectedNames).to.deep.equal(['gamma'])
            expect(document.activeElement?.closest('tr')).to.equal(row('gamma'))
        })

        // A delete the user cancelled must be forgotten. Otherwise, when one of those variables is
        // cleared some other way later, the browser treats it as this delete finishing and moves the
        // selection to the row where the variable was
        test('a cancelled delete does not move the selection when a variable is cleared later', () => {
            clickRow('alpha', {})
            clickRow('gamma', { ctrlKey: true })
            press('Delete', {})
            handleMessage({ type: 'deleteCancelled' })
            handleMessage({ type: 'setData', rows: [testRows[1], testRows[2]] })

            expect(getState().selectedNames).to.deep.equal(['gamma'])
        })

        // A delete that failed in MATLAB is forgotten the same way
        test('a failed delete does not move the selection when a variable is cleared later', () => {
            clickRow('alpha', {})
            clickRow('gamma', { ctrlKey: true })
            press('Delete', {})
            handleMessage({ type: 'operationError', operation: 'delete', variable: 'alpha', message: 'MATLAB is not ready' })
            handleMessage({ type: 'setData', rows: [testRows[1], testRows[2]] })

            expect(getState().selectedNames).to.deep.equal(['gamma'])
        })

        // Right-click outside the selection selects that row first; inside, it keeps the selection
        test('right-click selects an unselected row but keeps an existing selection', () => {
            clickRow('alpha', {})
            clickRow('beta', { ctrlKey: true })
            row('beta').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))
            expect(getState().selectedNames).to.deep.equal(['alpha', 'beta'])

            row('gamma').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))
            expect(getState().selectedNames).to.deep.equal(['gamma'])
        })

        // The host can ask the webview to act on the selection (context menu with several rows)
        test('deleteSelection and openSelection from the host act on the selection', () => {
            clickRow('alpha', {})
            clickRow('beta', { ctrlKey: true })
            handleMessage({ type: 'deleteSelection' })
            handleMessage({ type: 'openSelection' })

            expect(postedMessages.filter(m => m.type === 'deleteVariables' || m.type === 'openVariables')).to.deep.equal([
                { type: 'deleteVariables', variables: ['alpha', 'beta'] },
                { type: 'openVariables', variables: ['alpha', 'beta'] }
            ])
        })

        // With variables hidden by the display limit, selecting every shown row offers "Select all N variables"
        test('the status bar offers Select all only when every shown row is selected and some are hidden', () => {
            handleMessage({ type: 'setTruncationInfo', displayedCount: 3, totalCount: 1500 })
            expect(statusLinks().map(l => l.textContent)).to.deep.equal(['Change limit'])

            press('a', { ctrlKey: true })
            expect(statusLinks().map(l => l.textContent)).to.deep.equal(['Change limit', 'Select all 1,500 variables'])

            statusLinks()[1].click()
            expect(getState().selectionMode).to.equal('allVariables')
            // The mode is shown as text only; there is no link to leave it
            expect(statusLinks().map(l => l.textContent)).to.deep.equal(['Change limit'])
            expect(document.querySelector('.wsb-status-bar')?.textContent).to.include('All 1,500 variables selected.')
            expect(menuContext()).to.deep.include({ wsbMultiSelect: true, wsbAllVariables: true })
        })

        // With every variable selected, delete, copy and open go to the host, which knows the hidden names
        test('in all-variables mode delete, copy and open go to the host as all-variables actions', () => {
            handleMessage({ type: 'setTruncationInfo', displayedCount: 3, totalCount: 1500 })
            press('a', { ctrlKey: true })
            statusLinks()[1].click()
            clickRow('alpha', { ctrlKey: true })
            // Any selection change leaves all-variables mode; enter it again for the actions
            press('a', { ctrlKey: true })
            statusLinks()[1].click()
            postedMessages = []

            press('Delete', {})
            press('c', { ctrlKey: true })
            press('d', { ctrlKey: true })

            expect(postedMessages.map(m => m.type)).to.deep.equal(['deleteAllVariables', 'copyAllVariableNames', 'openAllVariables'])
            expect(writeText.called).to.equal(false)
        })

        // With no status bar link to leave all-variables mode, a plain row click is the mouse way out:
        // it must leave the mode and select only that row, and the status bar must stop saying all are selected
        test('a plain row click leaves all-variables mode and selects only that row', () => {
            handleMessage({ type: 'setTruncationInfo', displayedCount: 3, totalCount: 1500 })
            press('a', { ctrlKey: true })
            statusLinks()[1].click()

            clickRow('beta', {})

            expect(getState().selectionMode).to.equal('shown')
            expect(getState().selectedNames).to.deep.equal(['beta'])
            expect(document.querySelector('.wsb-status-bar')?.textContent).to.not.include('variables selected')
        })

        // VS Code forwards every keydown that reaches the webview's window to the workbench, default
        // prevented or not. A handled Ctrl+A that got there also ran VS Code's Select All, which highlighted
        // the status bar text. Keys the browser doesn't handle, such as F6, must still get there
        test('a handled key stops before the window, and an unhandled key still reaches it', () => {
            const reachedWindow: string[] = []
            const onWindowKeydown = (e: KeyboardEvent): void => { reachedWindow.push(e.key) }
            window.addEventListener('keydown', onWindowKeydown)
            try {
                clickRow('alpha', {})
                press('a', { ctrlKey: true })
                press('F6', {})
            } finally {
                window.removeEventListener('keydown', onWindowKeydown)
            }

            expect(getState().selectedNames).to.deep.equal(['alpha', 'beta', 'gamma'])
            expect(reachedWindow).to.deep.equal(['F6'])
        })
    })

    // ── Drag selection ──
    // Pressing on a row and dragging selects the rows in between, as in the Variable Viewer. jsdom has no
    // layout, so rows are given fixed client positions (alpha 100–120, beta 120–140, gamma 140–160) inside
    // a 300px-high scroll area; the rows sit away from the auto-scroll edge zones so no scrolling starts.

    suite('drag selection', () => {
        const ROW_TOP: number = 100
        const ROW_HEIGHT: number = 20
        let wrap: HTMLElement

        function row (name: string): HTMLTableRowElement {
            return document.querySelector(`tr[data-var="${name}"]`) as HTMLTableRowElement
        }

        function nameInput (name: string): HTMLInputElement {
            return row(name).querySelector('.wsb-name-input') as HTMLInputElement
        }

        // Vertical centre of a row, in client coordinates
        function rowY (name: string): number {
            const index = Array.from(row(name).parentElement?.children ?? []).indexOf(row(name))
            return ROW_TOP + index * ROW_HEIGHT + ROW_HEIGHT / 2
        }

        function pointer (type: string, target: Element, init: PointerEventInit): void {
            target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, clientX: 50, ...init }))
        }

        function pressOn (name: string, init: PointerEventInit): void {
            pointer('pointerdown', nameInput(name), { button: 0, buttons: 1, clientY: rowY(name), ...init })
        }

        function moveTo (clientY: number): void {
            pointer('pointermove', wrap, { buttons: 1, clientY })
        }

        function release (clientY: number): void {
            pointer('pointerup', wrap, { button: 0, buttons: 0, clientY })
        }

        setup(() => {
            init(mockApi)
            populateTable()
            postedMessages = []
            wrap = document.querySelector('.wsb-table-wrap') as HTMLElement
            Object.defineProperty(wrap, 'clientHeight', { value: 300, configurable: true })
            sinon.stub(wrap, 'getBoundingClientRect').returns({ top: 0, bottom: 300, left: 0, right: 400, width: 400, height: 300, x: 0, y: 0, toJSON: () => ({}) })
            // Every row element, including ones rebuilt by a data refresh, reports its position from its index
            sinon.stub(window.HTMLTableRowElement.prototype, 'getBoundingClientRect').callsFake(function (this: HTMLTableRowElement): DOMRect {
                const index = Array.from(this.parentElement?.children ?? []).indexOf(this)
                const top = ROW_TOP + index * ROW_HEIGHT
                return { top, bottom: top + ROW_HEIGHT, left: 0, right: 400, width: 400, height: ROW_HEIGHT, x: 0, y: top, toJSON: () => ({}) }
            })
        })

        // The core gesture: the range follows the pointer down and back up, and the result holds after release
        test('dragging from one row to another selects the rows in between', () => {
            pressOn('alpha', {})
            moveTo(rowY('gamma'))
            expect(getState().selectedNames).to.deep.equal(['alpha', 'beta', 'gamma'])
            moveTo(rowY('beta'))
            expect(getState().selectedNames).to.deep.equal(['alpha', 'beta'])
            release(rowY('beta'))
            expect(getState().selectedNames).to.deep.equal(['alpha', 'beta'])
            expect(row('beta').getAttribute('aria-selected')).to.equal('true')
        })

        // Capture before the threshold would send a plain click to the scroll area instead of the input,
        // breaking click-to-edit and double-click-to-open; so a small jitter must not capture
        test('a move within the drag threshold neither captures the pointer nor changes the selection', () => {
            pressOn('alpha', {})
            moveTo(rowY('alpha') + 2)
            expect(wrap.hasPointerCapture(1)).to.equal(false)
            expect(getState().selectedNames).to.deep.equal([])
            moveTo(rowY('beta'))
            expect(wrap.hasPointerCapture(1)).to.equal(true)
            release(rowY('beta'))
            expect(wrap.hasPointerCapture(1)).to.equal(false)
        })

        // A drag within one row ends with a click on it; that click must not collapse the range,
        // and the next real click must be handled again
        test('the click that ends a drag keeps the range, and the next click is handled', () => {
            pressOn('alpha', {})
            moveTo(rowY('gamma'))
            release(rowY('gamma'))
            nameInput('gamma').dispatchEvent(new MouseEvent('click', { bubbles: true }))
            expect(getState().selectedNames).to.deep.equal(['alpha', 'beta', 'gamma'])

            pressOn('beta', {})
            release(rowY('beta'))
            nameInput('beta').dispatchEvent(new MouseEvent('click', { bubbles: true }))
            expect(getState().selectedNames).to.deep.equal(['beta'])
        })

        // Ctrl+drag adds to the selection, and shrinking the range keeps the rows selected before
        test('Ctrl+drag adds a range to the existing selection', () => {
            row('gamma').click()
            pressOn('alpha', { ctrlKey: true })
            moveTo(rowY('beta'))
            expect(getState().selectedNames).to.deep.equal(['alpha', 'beta', 'gamma'])
            moveTo(rowY('alpha') - 6)
            expect(getState().selectedNames).to.deep.equal(['alpha', 'gamma'])
            release(rowY('alpha'))
        })

        // MATLAB can push new data mid-drag and rebuild the rows; the drag must keep going on the new rows
        test('a data refresh during a drag keeps the drag going', () => {
            pressOn('alpha', {})
            moveTo(rowY('beta'))
            handleMessage({ type: 'setColumns', columns: testColumns })
            handleMessage({ type: 'setData', rows: testRows })
            moveTo(rowY('gamma'))
            expect(getState().selectedNames).to.deep.equal(['alpha', 'beta', 'gamma'])
            release(rowY('gamma'))
        })

        // Right-click opens the context menu; it must never turn into a selection drag
        test('a right-button press never starts a drag', () => {
            pointer('pointerdown', nameInput('alpha'), { button: 2, buttons: 2, clientY: rowY('alpha') })
            pointer('pointermove', wrap, { buttons: 2, clientY: rowY('gamma') })
            expect(wrap.hasPointerCapture(1)).to.equal(false)
            expect(getState().selectedNames).to.deep.equal([])
        })

        // A drag sends no click, so the rename in progress must be committed when the drag starts,
        // as a click on another row would
        test('starting a drag commits a name edit in progress', () => {
            const clock = sinon.useFakeTimers()
            try {
                const input = nameInput('alpha')
                enterEditViaClicks(input, clock)
                input.value = 'delta'
                pressOn('beta', {})
                moveTo(rowY('gamma'))
                release(rowY('gamma'))
            } finally {
                clock.restore()
            }
            const renameMsg = postedMessages.find(m => m.type === 'renameVariable')
            expect(renameMsg).to.not.be.undefined
        })

        // A plain click focuses the cell, never the read-only input: Chromium restores an input's last text
        // selection when code focuses it, which showed a highlight on click. The cell losing focus is then
        // what clears the edit timestamp; a stale one would make a later single click start editing
        test('a plain click focuses the cell, and focusing another cell clears its edit timestamp', () => {
            const clock = sinon.useFakeTimers()
            try {
                clock.tick(1)
                nameInput('alpha').dispatchEvent(new MouseEvent('click', { bubbles: true }))
                expect(document.activeElement).to.equal(nameInput('alpha').closest('td'))
                nameInput('beta').dispatchEvent(new MouseEvent('click', { bubbles: true }))
                expect(nameInput('alpha').dataset.editReady).to.equal(undefined)
                clock.tick(350)
                nameInput('alpha').dispatchEvent(new MouseEvent('click', { bubbles: true }))
                expect(nameInput('alpha').readOnly).to.equal(true)
            } finally {
                clock.restore()
            }
        })

        // Click-to-edit must survive the new press handling: a press, release and click, twice, slowly
        test('two slow clicks with full press sequences still enter edit mode on a single row', () => {
            const clock = sinon.useFakeTimers()
            try {
                clock.tick(1)
                const input = nameInput('alpha')
                for (let i = 0; i < 2; i++) {
                    pressOn('alpha', {})
                    input.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail: 1 }))
                    release(rowY('alpha'))
                    input.dispatchEvent(new MouseEvent('click', { bubbles: true }))
                    clock.tick(350)
                }
                expect(getState().selectedNames).to.deep.equal(['alpha'])
                expect(input.readOnly).to.equal(false)
            } finally {
                clock.restore()
            }
        })

        // Double-click-to-open must survive the new press handling
        test('a double-click with full press sequences opens the Variable Viewer', () => {
            const input = nameInput('beta')
            for (let detail = 1; detail <= 2; detail++) {
                pressOn('beta', {})
                input.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail }))
                release(rowY('beta'))
                input.dispatchEvent(new MouseEvent('click', { bubbles: true, detail }))
            }
            input.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
            expect(getState().selectedNames).to.deep.equal(['beta'])
            const openMsg = postedMessages.find(m => m.type === 'openVariable')
            expect(openMsg).to.not.be.undefined
        })

        // The reported bug: a cell edited earlier and left by clicking elsewhere keeps its select-all
        // selection, and focusing that input on the double-click's first click showed it highlighted
        // just before the Variable Viewer opened. The input must stay unfocused through the double-click
        test('a double-click on a previously edited cell never focuses its read-only input', () => {
            const clock = sinon.useFakeTimers()
            try {
                const input = nameInput('alpha')
                enterEditViaClicks(input, clock)
                nameInput('beta').dispatchEvent(new MouseEvent('click', { bubbles: true }))
                clock.tick(350)
                for (let detail = 1; detail <= 2; detail++) {
                    input.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail }))
                    input.dispatchEvent(new MouseEvent('click', { bubbles: true, detail }))
                }
                input.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
                expect(document.activeElement).to.equal(input.closest('td'))
                expect(input.readOnly).to.equal(true)
            } finally {
                clock.restore()
            }
        })
    })
})
