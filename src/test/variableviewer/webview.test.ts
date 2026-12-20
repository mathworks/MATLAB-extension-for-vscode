// Copyright 2026 The MathWorks, Inc.

// Tests for the Variable Viewer webview module: verifies grid rendering,
// on-demand data loading, special value display, type transitions, MATLAB state
// handling, pointer and keyboard selection, the status bar and screen reader
// announcements, keeping the selection across size changes, select by index,
// the context menu, and copy.

import { expect } from 'chai'
import * as sinon from 'sinon'
import { PanelHost } from '../../variableviewer/webview-host'
import { ExtToVVWebview, VariableMetadata, LabelInfo, GridViewState, VVWebviewToExt } from '../../variableviewer/types'
// The real exports object (not an import-star copy), so sinon can spy on what the renderer calls
import formatterModule = require('../../variableviewer/grid/SelectionFormatter')

// ── Helpers ──────────────────────────────────────────────────────

interface MockApi {
    postMessage: sinon.SinonStub
    getState: sinon.SinonStub
    setState: sinon.SinonStub
}

/**
 * Sets up the minimal shell DOM and creates a PanelHost instance.
 * Returns the mock API and the host for direct message dispatch.
 */
function setupWebview (): { api: MockApi, host: PanelHost } {
    document.body.innerHTML = ''
    document.body.dataset.varName = 'testVar'

    const container = document.createElement('div')
    container.className = 'vv-container'

    // Banner
    const banner = document.createElement('div')
    banner.className = 'vv-banner'
    banner.innerHTML = '<span class="vv-banner-name"></span><span class="vv-banner-meta"></span>'
    container.appendChild(banner)

    // Content root — renderers mount their DOM here
    const contentRoot = document.createElement('div')
    contentRoot.className = 'vv-content-root'
    container.appendChild(contentRoot)

    document.body.appendChild(container)

    const api: MockApi = { postMessage: sinon.stub(), getState: sinon.stub().returns(null), setState: sinon.stub() }
    const host = new PanelHost(api)
    host.init()

    // Stub clientHeight/clientWidth on .vv-grid-wrap after grid renderer creates it
    const origHandleMessage = host.handleMessage.bind(host)
    host.handleMessage = (msg: ExtToVVWebview) => {
        origHandleMessage(msg)
        // After a grid response, stub layout properties on the newly created grid wrap
        const gridWrap = document.querySelector('.vv-grid-wrap')
        if (gridWrap != null && !(gridWrap as any).__stubbed) {
            Object.defineProperty(gridWrap, 'clientHeight', { value: 600, configurable: true })
            Object.defineProperty(gridWrap, 'clientWidth', { value: 800, configurable: true })
            Object.defineProperty(gridWrap, 'scrollTop', { value: 0, configurable: true, writable: true })
            Object.defineProperty(gridWrap, 'scrollLeft', { value: 0, configurable: true, writable: true })
            ;(gridWrap as any).__stubbed = true
        }
    }

    return { api, host }
}

/**
 * Sends a variableResponse with cell data for a supported numeric type.
 */
function sendNumericResponse (host: PanelHost, rows: number, cols: number, className: string = 'double', cellData?: string[][]): void {
    const metadata: VariableMetadata = {
        dataType: className,
        size: [rows, cols],
        isSparse: false,
        isTall: false
    }

    const data: string[][] = cellData ?? Array.from({ length: rows }, (_, r) =>
        Array.from({ length: cols }, (_, c) => `${r + 1}.${c + 1}`)
    )

    host.handleMessage({
        type: 'variableResponse',
        varName: 'testVar',
        metadata,
        rendererType: 'grid',
        cells: { data, startRow: 0, startCol: 0 }
    })
}

/**
 * Sends a variableResponse with preview text for an unsupported type.
 */
function sendUnsupportedResponse (host: PanelHost, className: string = 'struct', preview: string = ''): void {
    const metadata: VariableMetadata = {
        dataType: className,
        size: [1, 1],
        isSparse: false,
        isTall: false
    }

    host.handleMessage({
        type: 'variableResponse',
        varName: 'testVar',
        metadata,
        rendererType: 'unsupported',
        preview: preview || `[1x1 ${className}]`
    })
}

// ── Pointer helpers ──────────────────────────────────────────────
// The grid captures the pointer on gridOuter, so after a press every move and the release are
// dispatched there, as a browser does under pointer capture.

const POINTER_ID = 1

function gridOuterElement (): HTMLElement {
    return document.querySelector('.vv-grid-outer') as HTMLElement
}

/** Primary-button press on an element; extra fields (modifiers, button, coordinates) override the defaults. */
function pressOn (el: Element, init: PointerEventInit): PointerEvent {
    const event = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: POINTER_ID, button: 0, buttons: 1, ...init })
    el.dispatchEvent(event)
    return event
}

/** Pointer move with the primary button held, at client coordinates. */
function moveTo (clientX: number, clientY: number): void {
    gridOuterElement().dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: POINTER_ID, buttons: 1, clientX, clientY }))
}

function release (): void {
    gridOuterElement().dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: POINTER_ID, button: 0, buttons: 0 }))
}

/** A plain click: press and release with no movement. */
function clickOn (el: Element): void {
    pressOn(el, {})
    release()
}

/** Client point of the middle of a cell, with gridWrap at the client origin and not scrolled (24 px rows, 80 px columns). */
function cellCenter (row: number, col: number): [number, number] {
    return [(col - 1) * 80 + 40, (row - 1) * 24 + 12]
}

/** Messages of one type the webview posted to the host, in order. */
function postedOfType<T extends VVWebviewToExt['type']> (api: MockApi, type: T): Array<Extract<VVWebviewToExt, { type: T }>> {
    return api.postMessage.getCalls()
        .map((c: sinon.SinonSpyCall) => c.args[0] as VVWebviewToExt)
        .filter((m): m is Extract<VVWebviewToExt, { type: T }> => m?.type === type)
}

/** Cells the webview sent for copies that need no MATLAB fetch, in order. */
function instantCopies (api: MockApi): Array<ReadonlyArray<readonly string[]>> {
    return postedOfType(api, 'copyCells').map(m => m.rows)
}

/** A copy event with focus in the grid, as Ctrl/Cmd+C or Edit → Copy fire it. */
function copyEvent (): Event {
    gridOuterElement().focus()
    const event = new Event('copy', { bubbles: true, cancelable: true })
    document.dispatchEvent(event)
    return event
}

// ── Tests ────────────────────────────────────────────────────────

suite('Variable Viewer Webview', () => {
    teardown(() => {
        sinon.restore()
    })

    // Verifies that the webview signals readiness to the extension host on initialization
    test('init posts ready message', () => {
        // Setup
        const { api } = setupWebview()

        // Exercise
        const readyMsg = api.postMessage.getCalls().find(
            (c: sinon.SinonSpyCall) => c.args[0]?.type === 'ready'
        )

        // Verify
        expect(readyMsg).to.not.be.undefined
    })

    // Verifies that receiving a variableResponse renders the banner with name, size, and class
    test('variableResponse renders banner with name and dimensions', () => {
        // Setup
        const { host } = setupWebview()

        // Exercise
        sendNumericResponse(host, 3, 4)
        const bannerName = document.querySelector('.vv-banner-name') as HTMLElement
        const bannerMeta = document.querySelector('.vv-banner-meta') as HTMLElement

        // Verify
        expect(bannerName.textContent).to.equal('testVar')
        expect(bannerMeta.textContent).to.equal('3x4 double')
    })

    // Verifies that a 3x4 matrix creates correct grid headers with 1-based indices
    test('variableResponse for numeric type renders grid headers with 1-based indices', () => {
        // Setup
        const { host } = setupWebview()

        // Exercise
        sendNumericResponse(host, 3, 4)
        const colHeaders = document.querySelectorAll('.vv-col-header')
        const rowHeaders = document.querySelectorAll('.vv-row-header')

        // Verify
        expect(colHeaders).to.have.lengthOf(4)
        expect(colHeaders[0].textContent).to.equal('1')
        expect(colHeaders[3].textContent).to.equal('4')
        expect(rowHeaders).to.have.lengthOf(3)
        expect(rowHeaders[0].textContent).to.equal('1')
        expect(rowHeaders[2].textContent).to.equal('3')
    })

    // Verifies that cell data from the variableResponse is rendered at correct positions
    test('variableResponse with cells renders string values at correct positions', () => {
        // Setup
        const { host } = setupWebview()

        // Exercise
        sendNumericResponse(host, 3, 3, 'double', [
            ['1.5', '2.5', '3.5'],
            ['4', '5', '6'],
            ['7', '8', '9']
        ])
        const cell11 = document.querySelector('.vv-cell[data-row="1"][data-col="1"]') as HTMLElement
        const cell13 = document.querySelector('.vv-cell[data-row="1"][data-col="3"]') as HTMLElement
        const cell23 = document.querySelector('.vv-cell[data-row="2"][data-col="3"]') as HTMLElement
        const cell32 = document.querySelector('.vv-cell[data-row="3"][data-col="2"]') as HTMLElement

        // Verify
        expect(cell11.textContent).to.equal('1.5')
        expect(cell13.textContent).to.equal('3.5')
        expect(cell23.textContent).to.equal('6')
        expect(cell32.textContent).to.equal('8')
    })

    // Verifies that NaN, Inf, and -Inf are displayed as server-formatted strings
    test('special floating-point values display as text', () => {
        // Setup
        const { host } = setupWebview()

        // Exercise
        sendNumericResponse(host, 1, 3, 'double', [['NaN', 'Inf', '-Inf']])
        const cellNaN = document.querySelector('.vv-cell[data-row="1"][data-col="1"]') as HTMLElement
        const cellInf = document.querySelector('.vv-cell[data-row="1"][data-col="2"]') as HTMLElement
        const cellNegInf = document.querySelector('.vv-cell[data-row="1"][data-col="3"]') as HTMLElement

        // Verify
        expect(cellNaN.textContent).to.equal('NaN')
        expect(cellInf.textContent).to.equal('Inf')
        expect(cellNegInf.textContent).to.equal('-Inf')
    })

    // Verifies that scrolling triggers a requestPage message with viewport bounds
    test('scroll triggers requestPage message with viewport bounds', () => {
        // Setup
        const clock = sinon.useFakeTimers()
        const { api, host } = setupWebview()
        sendNumericResponse(host, 200, 200)
        const gridWrap = document.querySelector('.vv-grid-wrap') as HTMLElement
        Object.defineProperty(gridWrap, 'scrollTop', { value: 1300, configurable: true })
        Object.defineProperty(gridWrap, 'clientHeight', { value: 500, configurable: true })
        Object.defineProperty(gridWrap, 'scrollLeft', { value: 0, configurable: true })
        Object.defineProperty(gridWrap, 'clientWidth', { value: 800, configurable: true })
        api.postMessage.resetHistory()

        // Exercise
        gridWrap.dispatchEvent(new Event('scroll'))
        clock.tick(150)
        const dataRequest = api.postMessage.getCalls().find(
            (c: sinon.SinonSpyCall) => c.args[0]?.type === 'requestPage' && c.args[0]?.startRow === 50
        )

        // Verify
        expect(dataRequest).to.not.be.undefined
        expect(dataRequest!.args[0].varName).to.equal('testVar')
        clock.restore()
    })

    // Verifies that clicking a cell updates the status bar with index and value
    test('selecting a cell updates status bar with index and value', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 2, 2, 'double', [['3.14', '2.71'], ['1.41', '1.73']])
        const cell = document.querySelector('.vv-cell[data-row="2"][data-col="1"]') as HTMLElement

        // Exercise
        clickOn(cell)
        const statusText = document.querySelector('.vv-status-text') as HTMLElement

        // Verify
        expect(statusText.textContent).to.equal('testVar(2,1) = 1.41')
    })

    // Verifies arrow key navigation moves selection between cells. Selection changes render in the next
    // animation frame (one render per frame), so the clock is advanced before the DOM is checked
    test('arrow key navigation moves selected cell', () => {
        // Setup
        const clock = sinon.useFakeTimers()
        const { host } = setupWebview()
        sendNumericResponse(host, 3, 3, 'double', [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9']])
        const cell11 = document.querySelector('.vv-cell[data-row="1"][data-col="1"]') as HTMLElement
        clickOn(cell11)

        // Exercise
        gridOuterElement().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
        clock.tick(16)
        const selected = Array.from(document.querySelectorAll<HTMLElement>('.vv-cell-selected'))
        clock.restore()

        // Verify
        expect(selected.length).to.equal(1)
        expect(selected[0].dataset.row).to.equal('1')
        expect(selected[0].dataset.col).to.equal('2')
    })

    // A plain arrow at the edge of the grid can't move, but is still a handled key: its browser default
    // (scrolling the page) is blocked and the cell stays selected
    test('arrow key at the grid edge is handled and keeps the cell selected', () => {
        // Setup
        const clock = sinon.useFakeTimers()
        const { host } = setupWebview()
        sendNumericResponse(host, 2, 2, 'double', [['1', '2'], ['3', '4']])
        const event = new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })

        // Exercise
        gridOuterElement().dispatchEvent(event)
        clock.tick(16)
        const selected = document.querySelector('.vv-cell-selected') as HTMLElement
        clock.restore()

        // Verify
        expect(event.defaultPrevented).to.equal(true)
        expect(selected.dataset.row).to.equal('1')
        expect(selected.dataset.col).to.equal('1')
    })

    // The grid has an active, selected cell (1,1) as soon as it is built, before it has focus,
    // and getting focus doesn't change the selection. aria-activedescendant is written in the render
    // pass, so the clock is advanced one frame before it is read
    test('cell (1,1) is selected when the grid is built, and focusing the grid changes nothing', () => {
        // Setup
        const clock = sinon.useFakeTimers()
        const { host } = setupWebview()
        sendNumericResponse(host, 3, 3, 'double', [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9']])
        const gridOuter = document.querySelector('.vv-grid-outer') as HTMLElement
        const statusText = document.querySelector('.vv-status-text') as HTMLElement
        const builtStatus = statusText.textContent
        const builtSelected = document.querySelector('.vv-cell-selected') as HTMLElement
        const cell22 = document.querySelector('.vv-cell[data-row="2"][data-col="2"]') as HTMLElement
        clickOn(cell22)

        // Exercise
        gridOuter.blur()
        gridOuter.focus()
        clock.tick(16)
        clock.restore()

        // Verify
        expect(builtStatus).to.equal('testVar(1,1) = 1')
        expect(builtSelected.dataset.row).to.equal('1')
        expect(builtSelected.dataset.col).to.equal('1')
        expect(statusText.textContent).to.equal('testVar(2,2) = 5')
        expect(gridOuter.getAttribute('aria-activedescendant')).to.equal('vv-cell-r2-c2')
    })

    // ── Selection rendering ─────────────────────────────────────────

    // The grid must declare multiple selection so screen readers report aria-selected per cell
    test('the grid declares aria-multiselectable', () => {
        // Setup
        const { host } = setupWebview()

        // Exercise
        sendNumericResponse(host, 3, 3)
        const gridOuter = document.querySelector('.vv-grid-outer') as HTMLElement

        // Verify
        expect(gridOuter.getAttribute('aria-multiselectable')).to.equal('true')
    })

    // A single selected cell is a one-cell block: fill, all four edges and the active-cell ring,
    // and it alone reports aria-selected="true"
    test('a clicked cell is selected and active with all four block edges, and no other cell is', () => {
        // Setup
        const clock = sinon.useFakeTimers()
        const { host } = setupWebview()
        sendNumericResponse(host, 3, 3)
        const target = document.querySelector('.vv-cell[data-row="2"][data-col="2"]') as HTMLElement

        // Exercise
        clickOn(target)
        clock.tick(16)
        clock.restore()
        const other = document.querySelector('.vv-cell[data-row="1"][data-col="1"]') as HTMLElement
        const selectedCells = document.querySelectorAll('.vv-cell[aria-selected="true"]')

        // Verify
        for (const cls of ['vv-cell-selected', 'vv-cell-active', 'vv-sel-top', 'vv-sel-bottom', 'vv-sel-left', 'vv-sel-right']) {
            expect(target.classList.contains(cls), cls).to.equal(true)
        }
        expect(target.getAttribute('aria-selected')).to.equal('true')
        expect(other.classList.contains('vv-cell-selected')).to.equal(false)
        expect(other.classList.contains('vv-cell-active')).to.equal(false)
        expect(other.getAttribute('aria-selected')).to.equal('false')
        expect(selectedCells.length).to.equal(1)
    })

    // Headers of the selected row and column are highlighted but are not "full", because a single
    // cell is not a whole row or column, so they don't report aria-selected
    test('the selected cell\'s row and column headers are highlighted but not marked fully selected', () => {
        // Setup
        const clock = sinon.useFakeTimers()
        const { host } = setupWebview()
        sendNumericResponse(host, 3, 3)
        const target = document.querySelector('.vv-cell[data-row="2"][data-col="3"]') as HTMLElement

        // Exercise
        clickOn(target)
        clock.tick(16)
        clock.restore()
        const rowHeader = document.querySelector('.vv-row-header[data-row="2"]') as HTMLElement
        const colHeader = document.querySelector('.vv-col-header[data-col="3"]') as HTMLElement
        const otherColHeader = document.querySelector('.vv-col-header[data-col="1"]') as HTMLElement

        // Verify
        for (const header of [rowHeader, colHeader]) {
            expect(header.classList.contains('vv-header-selected')).to.equal(true)
            expect(header.classList.contains('vv-header-active')).to.equal(true)
            expect(header.classList.contains('vv-header-full')).to.equal(false)
            expect(header.hasAttribute('aria-selected')).to.equal(false)
        }
        expect(otherColHeader.classList.contains('vv-header-selected')).to.equal(false)
    })

    // After a wheel scroll the active cell's pool node is reused for another cell; the proxy must take
    // over its id so aria-activedescendant still names an element that exists, with no duplicate id
    test('the active-cell proxy carries the active cell while it is scrolled out of the rendered window', () => {
        // Setup
        const clock = sinon.useFakeTimers()
        const { host } = setupWebview()
        sendNumericResponse(host, 200, 200)
        const gridWrap = document.querySelector('.vv-grid-wrap') as HTMLElement
        const gridOuter = document.querySelector('.vv-grid-outer') as HTMLElement

        // Exercise
        Object.defineProperty(gridWrap, 'scrollTop', { value: 2400, configurable: true, writable: true })
        gridWrap.dispatchEvent(new Event('scroll'))
        clock.tick(16)
        const withId = Array.from(document.querySelectorAll('[id="vv-cell-r1-c1"]'))
        const proxyRow = document.querySelector('.vv-active-proxy-row') as HTMLElement
        const proxy = document.querySelector('.vv-active-proxy') as HTMLElement
        clock.restore()

        // Verify
        expect(gridOuter.getAttribute('aria-activedescendant')).to.equal('vv-cell-r1-c1')
        expect(withId).to.deep.equal([proxy])
        expect(proxyRow.hidden).to.equal(false)
        expect(proxyRow.getAttribute('aria-rowindex')).to.equal('1')
        expect(proxy.getAttribute('aria-colindex')).to.equal('1')
        expect(proxy.getAttribute('aria-selected')).to.equal('true')
        expect(proxy.getAttribute('aria-label')).to.equal('testVar row 1 column 1 value 1.1')
    })

    // Scrolling back hands the id back to the pool cell; the proxy is hidden from assistive technology
    test('the proxy gives up the id and hides when the active cell is drawn again', () => {
        // Setup
        const clock = sinon.useFakeTimers()
        const { host } = setupWebview()
        sendNumericResponse(host, 200, 200)
        const gridWrap = document.querySelector('.vv-grid-wrap') as HTMLElement
        Object.defineProperty(gridWrap, 'scrollTop', { value: 2400, configurable: true, writable: true })
        gridWrap.dispatchEvent(new Event('scroll'))
        clock.tick(16)

        // Exercise
        Object.defineProperty(gridWrap, 'scrollTop', { value: 0, configurable: true, writable: true })
        gridWrap.dispatchEvent(new Event('scroll'))
        clock.tick(16)
        const withId = Array.from(document.querySelectorAll('[id="vv-cell-r1-c1"]'))
        const proxyRow = document.querySelector('.vv-active-proxy-row') as HTMLElement
        const proxy = document.querySelector('.vv-active-proxy') as HTMLElement
        clock.restore()

        // Verify
        expect(withId.length).to.equal(1)
        expect(withId[0].classList.contains('vv-cell')).to.equal(true)
        expect(proxy.hasAttribute('id')).to.equal(false)
        expect(proxyRow.hidden).to.equal(true)
    })

    // Row elements are reused while scrolling, so the stripe must follow the data row it shows, not
    // the element's position; otherwise scrolling by one row moves every stripe to the other rows
    test('striped rows stay on even data rows whichever row the rendered window starts at', () => {
        // Setup
        const clock = sinon.useFakeTimers()
        const { host } = setupWebview()
        sendNumericResponse(host, 200, 2)
        const gridWrap = document.querySelector('.vv-grid-wrap') as HTMLElement
        const stripedRowsAreEven = (): boolean => Array.from(document.querySelectorAll<HTMLElement>('.vv-pool-row'))
            .filter(row => row.dataset.row != null && row.style.display !== 'none')
            .every(row => row.classList.contains('vv-row-alt') === (Number(row.dataset.row) % 2 === 0))

        // Exercise: scroll so the rendered window starts on an even data row, then on an odd one
        Object.defineProperty(gridWrap, 'scrollTop', { value: 24 * 6, configurable: true, writable: true })
        gridWrap.dispatchEvent(new Event('scroll'))
        clock.tick(16)
        const afterFirstScroll = stripedRowsAreEven()
        Object.defineProperty(gridWrap, 'scrollTop', { value: 24 * 7, configurable: true, writable: true })
        gridWrap.dispatchEvent(new Event('scroll'))
        clock.tick(16)
        const afterSecondScroll = stripedRowsAreEven()
        const striped = document.querySelectorAll('.vv-row-alt').length
        clock.restore()

        // Verify
        expect(afterFirstScroll).to.equal(true)
        expect(afterSecondScroll).to.equal(true)
        expect(striped).to.be.greaterThan(0)
    })

    // Write-on-change: a render with nothing to change must not touch the DOM, so a drag at one
    // render per frame touches only cells whose state changed and screen readers get no stray events
    test('a render with no state change makes no DOM mutations', () => {
        // Setup
        const clock = sinon.useFakeTimers()
        const { host } = setupWebview()
        sendNumericResponse(host, 50, 20)
        const gridWrap = document.querySelector('.vv-grid-wrap') as HTMLElement
        const gridOuter = document.querySelector('.vv-grid-outer') as HTMLElement
        gridWrap.dispatchEvent(new Event('scroll'))
        clock.tick(16)
        const observer = new window.MutationObserver(() => {})
        observer.observe(gridOuter, { attributes: true, childList: true, characterData: true, subtree: true })

        // Exercise
        gridWrap.dispatchEvent(new Event('scroll'))
        clock.tick(16)
        const records = observer.takeRecords()
        observer.disconnect()
        clock.restore()

        // Verify
        expect(records.map(r => `${r.type} ${r.attributeName ?? ''} ${(r.target as HTMLElement).className ?? ''}`)).to.deep.equal([])
    })

    // Verifies that variableDeleted shows the deletion message
    test('variableDeleted shows deletion message', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 2, 2)

        // Exercise
        host.handleMessage({ type: 'variableDeleted', varName: 'testVar' })
        const contentRoot = document.querySelector('.vv-content-root') as HTMLElement

        // Verify
        expect(contentRoot.innerHTML).to.include('does not exist')
    })

    // Verifies that a scalar (1x1) renders a single-cell grid
    test('scalar renders single-cell grid', () => {
        // Setup
        const { host } = setupWebview()

        // Exercise
        sendNumericResponse(host, 1, 1, 'double', [['42']])
        const colHeaders = document.querySelectorAll('.vv-col-header')
        const rowHeaders = document.querySelectorAll('.vv-row-header')
        const cells = document.querySelectorAll('.vv-cell')

        // Verify
        expect(colHeaders).to.have.lengthOf(1)
        expect(rowHeaders).to.have.lengthOf(1)
        expect(cells).to.have.lengthOf(1)
    })

    // Verifies that a row vector (1xN) renders as a single row with N columns
    test('row vector renders single row with N columns', () => {
        // Setup
        const { host } = setupWebview()

        // Exercise
        sendNumericResponse(host, 1, 5)
        const rowHeaders = document.querySelectorAll('.vv-row-header')
        const colHeaders = document.querySelectorAll('.vv-col-header')

        // Verify
        expect(rowHeaders).to.have.lengthOf(1)
        expect(colHeaders).to.have.lengthOf(5)
    })

    // Verifies that an empty array (0xN) renders the grid scaffolding with column headers but no rows
    test('empty array renders grid with column headers and no data rows', () => {
        // Setup
        const { host } = setupWebview()

        // Exercise
        host.handleMessage({
            type: 'variableResponse',
            varName: 'testVar',
            metadata: { dataType: 'double', size: [0, 3], isSparse: false, isTall: false },
            rendererType: 'grid'
        })
        const banner = document.querySelector('.vv-banner-meta') as HTMLElement
        const gridWrap = document.querySelector('.vv-grid-wrap')
        const colHeaders = document.querySelectorAll('.vv-col-header')
        const cells = document.querySelectorAll('.vv-cell[data-row]')

        // Verify
        expect(banner.textContent).to.equal('0x3 double')
        expect(gridWrap).to.not.equal(null)
        expect(colHeaders).to.have.lengthOf(3)
        expect(cells).to.have.lengthOf(0)
    })

    // Verifies type transition from supported to unsupported switches renderer
    test('type transition supported → unsupported shows preview view', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 3, 3)

        // Exercise
        sendUnsupportedResponse(host, 'struct', 'Name: [1x1 string]')
        const gridWrap = document.querySelector('.vv-grid-wrap')
        const previewWrap = document.querySelector('.vv-preview-wrap')

        // Verify
        expect(gridWrap).to.be.null
        expect(previewWrap).to.not.be.null
    })

    // Verifies type transition from unsupported to supported switches renderer
    test('type transition unsupported → supported shows grid view', () => {
        // Setup
        const { host } = setupWebview()
        sendUnsupportedResponse(host, 'struct')

        // Exercise
        sendNumericResponse(host, 4, 4)
        const gridWrap = document.querySelector('.vv-grid-wrap')
        const previewWrap = document.querySelector('.vv-preview-wrap')

        // Verify
        expect(gridWrap).to.not.be.null
        expect(previewWrap).to.be.null
    })

    // Verifies that unsupported type response shows the preview view without the grid
    test('unsupported type shows preview view without grid', () => {
        // Setup
        const { host } = setupWebview()

        // Exercise
        sendUnsupportedResponse(host, 'cell')
        const gridWrap = document.querySelector('.vv-grid-wrap')
        const previewWrap = document.querySelector('.vv-preview-wrap')

        // Verify
        expect(gridWrap).to.be.null
        expect(previewWrap).to.not.be.null
    })

    // Verifies that receiving a variableResponse with preview populates the preview text
    test('variableResponse with preview populates preview text', () => {
        // Setup
        const { host } = setupWebview()

        // Exercise
        sendUnsupportedResponse(host, 'struct', 'Name: [1x1 string]\nAge: [1x1 double]')
        const previewText = document.querySelector('.vv-preview-text') as HTMLPreElement

        // Verify
        expect(previewText.textContent).to.include('Name: [1x1 string]')
        expect(previewText.textContent).to.include('Age: [1x1 double]')
    })

    // Verifies that an error message is displayed in the status bar
    test('error message displays in status bar', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 2, 2)

        // Exercise
        host.handleMessage({
            type: 'error',
            varName: 'testVar',
            requestType: 'QueryVariable',
            message: 'Variable access denied'
        })
        const statusText = document.querySelector('.vv-status-text') as HTMLElement

        // Verify
        expect(statusText.textContent).to.include('Variable access denied')
        expect(statusText.classList.contains('vv-error')).to.equal(true)
    })

    // Verifies that dataStale triggers a new data request for the visible chunk
    test('dataStale re-requests visible data', () => {
        // Setup
        const { api, host } = setupWebview()
        sendNumericResponse(host, 3, 3, 'double', [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9']])
        api.postMessage.resetHistory()

        // Exercise
        host.handleMessage({ type: 'dataStale' })
        const dataRequest = api.postMessage.getCalls().find(
            (c: sinon.SinonSpyCall) => c.args[0]?.type === 'requestPage'
        )

        // Verify
        expect(dataRequest).to.not.be.undefined
    })

    // Verifies that dataStale keeps the selection and the visible value on screen while the value is
    // re-fetched: clearing the cache first blanked the grid for a round trip, which flickered on every command
    test('dataStale keeps the selection and its value while the visible chunk is re-requested', () => {
        // Setup
        const { api, host } = setupWebview()
        sendNumericResponse(host, 2, 2, 'double', [['4', '5'], ['6', '7']])
        const cell = document.querySelector('.vv-cell[data-row="2"][data-col="1"]') as HTMLElement
        clickOn(cell)
        api.postMessage.resetHistory()

        // Exercise
        host.handleMessage({ type: 'dataStale' })
        const statusText = document.querySelector('.vv-status-text') as HTMLElement
        const refetched = api.postMessage.getCalls().some(
            (c: sinon.SinonSpyCall) => c.args[0]?.type === 'requestPage' && c.args[0]?.startRow === 0 && c.args[0]?.startCol === 0
        )

        // Verify
        expect(statusText.textContent).to.equal('testVar(2,1) = 6')
        expect(refetched).to.equal(true)
    })

    // Verifies that the status bar is absent when in preview view
    test('type transition to unsupported removes status bar', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 2, 2)

        // Exercise
        sendUnsupportedResponse(host, 'struct')
        const statusBar = document.querySelector('.vv-status-bar')

        // Verify
        expect(statusBar).to.be.null
    })

    // Verifies that the status bar is present when in grid view
    test('type transition to supported creates status bar', () => {
        // Setup
        const { host } = setupWebview()
        sendUnsupportedResponse(host, 'struct')

        // Exercise
        sendNumericResponse(host, 3, 3)
        const statusBar = document.querySelector('.vv-status-bar')

        // Verify
        expect(statusBar).to.not.be.null
    })
})

// ── Table Support Tests ─────────────────────────────────────────

/**
 * Sends a variableResponse with table metadata including column labels.
 */
function sendTableResponse (host: PanelHost, rows: number, cols: number, columnNames: string[], cellData?: string[][], rowLabels?: LabelInfo[]): void {
    const metadata: VariableMetadata = {
        dataType: 'table',
        size: [rows, cols],
        isSparse: false,
        isTall: false
    }

    const data: string[][] = cellData ?? Array.from({ length: rows }, (_, r) =>
        Array.from({ length: cols }, (_, c) => `cell_${r + 1}_${c + 1}`)
    )

    host.handleMessage({
        type: 'variableResponse',
        varName: 'testVar',
        metadata,
        columns: { labels: columnNames.map((name, i) => ({ id: String(i + 1), name })) },
        rows: rowLabels != null ? { labels: rowLabels } : undefined,
        rendererType: 'grid',
        cells: { data, startRow: 0, startCol: 0 }
    })
}

suite('Variable Viewer Webview — Table Support', () => {
    teardown(() => {
        sinon.restore()
    })

    // Verifies that table response renders named column headers
    test('table renders named column headers', () => {
        // Setup
        const { host } = setupWebview()

        // Exercise
        sendTableResponse(host, 3, 3, ['Name', 'Age', 'Height'])
        const colHeaders = document.querySelectorAll('.vv-col-header')

        // Verify
        expect(colHeaders).to.have.lengthOf(3)
        expect(colHeaders[0].textContent).to.equal('Name')
        expect(colHeaders[1].textContent).to.equal('Age')
        expect(colHeaders[2].textContent).to.equal('Height')
    })

    // Verifies that table without row labels renders 1-based row indices
    test('table without row labels renders 1-based row indices', () => {
        // Setup
        const { host } = setupWebview()

        // Exercise
        sendTableResponse(host, 3, 2, ['A', 'B'])
        const rowHeaders = document.querySelectorAll('.vv-row-header')

        // Verify
        expect(rowHeaders).to.have.lengthOf(3)
        expect(rowHeaders[0].textContent).to.equal('1')
        expect(rowHeaders[1].textContent).to.equal('2')
        expect(rowHeaders[2].textContent).to.equal('3')
    })

    // Verifies that table with row labels renders named row headers
    test('table with row labels renders named row headers', () => {
        // Setup
        const { host } = setupWebview()
        const rowLabels: LabelInfo[] = [
            { id: '1', name: 'Alice' },
            { id: '2', name: 'Bob' },
            { id: '3', name: 'Charlie' }
        ]

        // Exercise
        sendTableResponse(host, 3, 2, ['Score', 'Grade'], undefined, rowLabels)
        const rowHeaders = document.querySelectorAll('.vv-row-header')

        // Verify
        expect(rowHeaders).to.have.lengthOf(3)
        expect(rowHeaders[0].textContent).to.equal('Alice')
        expect(rowHeaders[1].textContent).to.equal('Bob')
        expect(rowHeaders[2].textContent).to.equal('Charlie')
    })

    // MATLAB sends only the requested page's labels, each with its 1-based position as id (#362)
    test('a later page of column labels does not replace the names of earlier columns', () => {
        // Setup
        const { host } = setupWebview()
        const metadata: VariableMetadata = { dataType: 'table', size: [3, 50], isSparse: false, isTall: false }
        const page = (startCol: number, numCols: number): Extract<ExtToVVWebview, { type: 'variableResponse' }> => ({
            type: 'variableResponse',
            varName: 'testVar',
            metadata,
            columns: { labels: Array.from({ length: numCols }, (_, i) => ({ id: String(startCol + i + 1), name: `Var${startCol + i + 1}` })) },
            rendererType: 'grid',
            cells: { data: Array.from({ length: 3 }, () => Array.from({ length: numCols }, () => 'x')), startRow: 0, startCol }
        })
        host.handleMessage(page(0, 20))

        // Exercise
        host.handleMessage(page(20, 20))
        const colHeaders = document.querySelectorAll('.vv-col-header')

        // Verify
        expect(colHeaders[0].textContent).to.equal('Var1')
        expect(colHeaders[1].textContent).to.equal('Var2')
    })

    // Row names arrive per page too, so a later page of rows must not relabel the first rows
    test('a later page of row labels does not replace the names of earlier rows', () => {
        // Setup
        const { host } = setupWebview()
        const metadata: VariableMetadata = { dataType: 'table', size: [100, 1], isSparse: false, isTall: false }
        const page = (startRow: number, numRows: number): Extract<ExtToVVWebview, { type: 'variableResponse' }> => ({
            type: 'variableResponse',
            varName: 'testVar',
            metadata,
            columns: { labels: [{ id: '1', name: 'A' }] },
            rows: { labels: Array.from({ length: numRows }, (_, i) => ({ id: String(startRow + i + 1), name: `R${startRow + i + 1}` })) },
            rendererType: 'grid',
            cells: { data: Array.from({ length: numRows }, () => ['x']), startRow, startCol: 0 }
        })
        host.handleMessage(page(0, 50))

        // Exercise
        host.handleMessage(page(50, 50))
        const rowHeaders = document.querySelectorAll('.vv-row-header')

        // Verify
        expect(rowHeaders[0].textContent).to.equal('R1')
        expect(rowHeaders[1].textContent).to.equal('R2')
    })

    // Verifies that a long column name widens that column beyond default
    test('long column name widens column beyond minimum', () => {
        // Setup
        const { host } = setupWebview()

        // Exercise
        sendTableResponse(host, 2, 2, ['VeryLongVariableNameForTesting', 'X'])
        const colHeaders = document.querySelectorAll('.vv-col-header')
        const wideHeader = colHeaders[0] as HTMLElement
        const narrowHeader = colHeaders[1] as HTMLElement
        const wideWidth = parseInt(wideHeader.style.width, 10)
        const narrowWidth = parseInt(narrowHeader.style.width, 10)

        // Verify
        expect(wideWidth).to.be.greaterThan(80)
        expect(narrowWidth).to.equal(80)
    })

    // Verifies that table cells display pre-formatted complex values
    test('table with complex cells shows flattened text', () => {
        // Setup
        const { host } = setupWebview()

        // Exercise
        sendTableResponse(host, 2, 3, ['Numbers', 'Matrix', 'Nested'], [
            ['42', '1x3 double', '1x1 table'],
            ['7', '2x2 single', '3x1 cell']
        ])
        const cell12 = document.querySelector('.vv-cell[data-row="1"][data-col="2"]') as HTMLElement
        const cell13 = document.querySelector('.vv-cell[data-row="1"][data-col="3"]') as HTMLElement
        const cell22 = document.querySelector('.vv-cell[data-row="2"][data-col="2"]') as HTMLElement

        // Verify
        expect(cell12.textContent).to.equal('1x3 double')
        expect(cell13.textContent).to.equal('1x1 table')
        expect(cell22.textContent).to.equal('2x2 single')
    })

    // Verifies that table cell selection updates status bar
    test('table cell selection updates status bar', () => {
        // Setup
        const { host } = setupWebview()
        sendTableResponse(host, 2, 2, ['Name', 'Value'], [['Alice', '100'], ['Bob', '200']])
        const cell = document.querySelector('.vv-cell[data-row="1"][data-col="2"]') as HTMLElement

        // Exercise
        clickOn(cell)
        const statusText = document.querySelector('.vv-status-text') as HTMLElement

        // Verify
        expect(statusText.textContent).to.equal('testVar(1,2) = 100')
    })

    // Verifies that the banner shows table type info
    test('table response renders banner with table type', () => {
        // Setup
        const { host } = setupWebview()

        // Exercise
        sendTableResponse(host, 5, 3, ['A', 'B', 'C'])
        const bannerMeta = document.querySelector('.vv-banner-meta') as HTMLElement

        // Verify
        expect(bannerMeta.textContent).to.equal('5x3 table')
    })
})

// ── Pointer selection ────────────────────────────────────────────
// jsdom has no layout: gridWrap sits at the client origin, so cellCenter() gives client coordinates.
// Rendering waits for the next animation frame, so each test advances the fake clock before reading the DOM.

suite('Variable Viewer Webview — pointer selection', () => {
    let clock: sinon.SinonFakeTimers

    setup(() => {
        clock = sinon.useFakeTimers()
    })

    teardown(() => {
        clock.restore()
        sinon.restore()
    })

    function cellEl (row: number, col: number): HTMLElement {
        return document.querySelector(`.vv-cell[data-row="${row}"][data-col="${col}"]`) as HTMLElement
    }

    function selectedCells (): string[] {
        clock.tick(16)
        return Array.from(document.querySelectorAll<HTMLElement>('.vv-cell-selected'))
            .map(cell => `${cell.dataset.row ?? ''},${cell.dataset.col ?? ''}`)
            .sort()
    }

    function activeDescendant (): string | null {
        clock.tick(16)
        return gridOuterElement().getAttribute('aria-activedescendant')
    }

    function dragBetween (from: [number, number], to: [number, number], init: PointerEventInit): void {
        const [x0, y0] = cellCenter(from[0], from[1])
        const [x1, y1] = cellCenter(to[0], to[1])
        pressOn(cellEl(from[0], from[1]), { clientX: x0, clientY: y0, ...init })
        moveTo(x1, y1)
        release()
    }

    function stubViewHeight (height: number): HTMLElement {
        const gridWrap = document.querySelector('.vv-grid-wrap') as HTMLElement
        Object.defineProperty(gridWrap, 'clientHeight', { value: height, configurable: true })
        return gridWrap
    }

    const EDGE_CLASSES = ['vv-sel-top', 'vv-sel-bottom', 'vv-sel-left', 'vv-sel-right']

    // Shift+click selects the block from the anchor; the grid was built with (1,1) as the anchor
    test('Shift+click selects the block from the anchor to the clicked cell', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 6, 6)

        // Exercise
        pressOn(cellEl(2, 3), { shiftKey: true })
        release()

        // Verify
        expect(selectedCells()).to.deep.equal(['1,1', '1,2', '1,3', '2,1', '2,2', '2,3'])
    })

    // Ctrl+click adds the clicked row and column, so the result stays matrix-shaped
    test('Ctrl+click adds the clicked row and column to the selection', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 6, 6)

        // Exercise
        pressOn(cellEl(3, 3), { ctrlKey: true })
        release()

        // Verify
        expect(selectedCells()).to.deep.equal(['1,1', '1,3', '3,1', '3,3'])
        expect(activeDescendant()).to.equal('vv-cell-r3-c3')
    })

    // Ctrl+Shift+click keeps every earlier range and adds a block from the anchor
    test('Ctrl+Shift+click adds a block from the anchor and keeps earlier ranges', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 6, 6)
        clickOn(cellEl(2, 2))
        pressOn(cellEl(4, 4), { ctrlKey: true })
        release()

        // Exercise
        pressOn(cellEl(5, 5), { ctrlKey: true, shiftKey: true })
        release()

        // Verify: rows {2, 4, 5} x columns {2, 4, 5}
        expect(selectedCells()).to.deep.equal(['2,2', '2,4', '2,5', '4,2', '4,4', '4,5', '5,2', '5,4', '5,5'])
    })

    // A drag selects the block from the press to the pointer; only its outer edges are marked
    test('a plain drag selects the block and marks only its outer edges', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 6, 6)

        // Exercise
        dragBetween([1, 1], [3, 2], {})
        const selected = selectedCells()
        const leftColumnMiddle = cellEl(2, 1)
        const topRight = cellEl(1, 2)

        // Verify
        expect(selected).to.deep.equal(['1,1', '1,2', '2,1', '2,2', '3,1', '3,2'])
        expect(activeDescendant()).to.equal('vv-cell-r3-c2')
        expect(EDGE_CLASSES.filter(c => leftColumnMiddle.classList.contains(c))).to.deep.equal(['vv-sel-left'])
        expect(EDGE_CLASSES.filter(c => topRight.classList.contains(c))).to.deep.equal(['vv-sel-top', 'vv-sel-right'])
    })

    // Ctrl+drag adds a block without dropping the earlier selection
    test('Ctrl+drag adds a block and keeps the earlier selection', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 6, 6)

        // Exercise
        dragBetween([3, 3], [4, 4], { ctrlKey: true })

        // Verify: rows {1, 3, 4} x columns {1, 3, 4}
        expect(selectedCells()).to.deep.equal(['1,1', '1,3', '1,4', '3,1', '3,3', '3,4', '4,1', '4,3', '4,4'])
    })

    // A column header click selects the whole column; its header is "full" and reports aria-selected
    test('a column header click selects the whole column and marks its header fully selected', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 6, 6)
        const header = document.querySelector('.vv-col-header[data-col="2"]') as HTMLElement

        // Exercise
        clickOn(header)
        const selected = selectedCells()

        // Verify
        expect(selected).to.deep.equal(['1,2', '2,2', '3,2', '4,2', '5,2', '6,2'])
        expect(header.classList.contains('vv-header-full')).to.equal(true)
        expect(header.getAttribute('aria-selected')).to.equal('true')
        expect(activeDescendant()).to.equal('vv-cell-r1-c2')
    })

    // A row header click selects the whole row
    test('a row header click selects the whole row', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 4, 4)
        const header = document.querySelector('.vv-row-header[data-row="3"]') as HTMLElement

        // Exercise
        clickOn(header)

        // Verify
        expect(selectedCells()).to.deep.equal(['3,1', '3,2', '3,3', '3,4'])
        expect(header.classList.contains('vv-header-full')).to.equal(true)
    })

    // The top-left corner selects every cell
    test('a corner click selects all cells', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 2, 3)

        // Exercise
        clickOn(document.querySelector('.vv-corner') as HTMLElement)

        // Verify
        expect(selectedCells()).to.deep.equal(['1,1', '1,2', '1,3', '2,1', '2,2', '2,3'])
    })

    // Right-clicking inside the selection keeps it, so a later context menu can act on all of it
    test('right-click on a selected cell keeps the selection; on an unselected cell it acts like a click', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 6, 6)
        dragBetween([1, 1], [2, 2], {})

        // Exercise
        pressOn(cellEl(1, 1), { button: 2, buttons: 2 })
        const afterSelectedRightClick = selectedCells()
        pressOn(cellEl(5, 5), { button: 2, buttons: 2 })

        // Verify
        expect(afterSelectedRightClick).to.deep.equal(['1,1', '1,2', '2,1', '2,2'])
        expect(selectedCells()).to.deep.equal(['5,5'])
    })

    // A right-click never starts a drag, so moving afterwards selects nothing more
    test('right-click never starts a drag', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 6, 6)

        // Exercise
        pressOn(cellEl(2, 2), { button: 2, buttons: 2 })
        moveTo(...cellCenter(4, 4))

        // Verify
        expect(selectedCells()).to.deep.equal(['2,2'])
        expect(gridOuterElement().hasPointerCapture(POINTER_ID)).to.equal(false)
    })

    // A press becomes a drag only after more than 4 px, so a small wobble across a cell border
    // still selects only the pressed cell
    test('movement within the drag threshold keeps a click a click', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 6, 6)

        // Exercise: press 2 px left of the border between columns 1 and 2, then move 4 px across it
        pressOn(cellEl(1, 1), { clientX: 78, clientY: 12 })
        moveTo(82, 12)
        release()

        // Verify
        expect(selectedCells()).to.deep.equal(['1,1'])
    })

    // A partly visible cell is scrolled into view on release, not on press, because scrolling while
    // the button is down would move content under the pointer
    test('a clicked, partly visible cell scrolls into view only when the button is released', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 20, 3)
        const gridWrap = stubViewHeight(100)

        // Exercise: row 5 spans 96-120 px, so it is cut off at the 100 px edge
        pressOn(cellEl(5, 1), { clientX: 40, clientY: 98 })
        const scrollTopWhilePressed = gridWrap.scrollTop
        release()

        // Verify
        expect(scrollTopWhilePressed).to.equal(0)
        expect(gridWrap.scrollTop).to.equal(20)
        expect(selectedCells()).to.deep.equal(['5,1'])
    })

    // Dragging past the bottom edge scrolls, and the selection keeps growing with the pointer held still
    test('dragging below the grid auto-scrolls and keeps extending the selection', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 40, 2)
        const gridWrap = stubViewHeight(100)
        pressOn(cellEl(1, 1), { clientX: 40, clientY: 12 })

        // Exercise: hold the pointer 30 px below the bottom edge for two frames
        moveTo(40, 130)
        clock.tick(32)
        const active = activeDescendant()
        release()

        // Verify
        expect(gridWrap.scrollTop).to.be.greaterThan(0)
        expect(active).to.match(/^vv-cell-r([6-9]|\d\d)-c1$/)
    })

    // A column-header drag covers columns only, so it never scrolls the grid up or down
    test('a column header drag does not scroll vertically', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 40, 4)
        const gridWrap = stubViewHeight(100)
        const header = document.querySelector('.vv-col-header[data-col="1"]') as HTMLElement
        pressOn(header, { clientX: 40, clientY: -12 })

        // Exercise: drag sideways into column 2 while far below the grid
        moveTo(120, 300)
        clock.tick(48)
        release()

        // Verify
        expect(gridWrap.scrollTop).to.equal(0)
        expect(selectedCells().filter(c => c.startsWith('1,'))).to.deep.equal(['1,1', '1,2'])
    })

    // A wheel scroll during a drag re-runs hit-testing at the last pointer position, so the
    // selection follows the content without waiting for the next pointer move
    test('a wheel scroll during a drag updates the selection without a pointer move', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 40, 2)
        const gridWrap = document.querySelector('.vv-grid-wrap') as HTMLElement
        pressOn(cellEl(1, 1), { clientX: 40, clientY: 12 })
        moveTo(40, 36)

        // Exercise: content scrolls up by two rows under the still pointer
        gridWrap.scrollTop = 48
        gridWrap.dispatchEvent(new Event('scroll'))
        const active = activeDescendant()
        release()

        // Verify
        expect(active).to.equal('vv-cell-r4-c1')
    })

    // Pressing another button during a drag ends it and keeps the selection so far
    test('a second button pressed during a drag ends the drag and keeps the selection', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 6, 6)
        pressOn(cellEl(1, 1), { clientX: 40, clientY: 12 })
        moveTo(...cellCenter(2, 2))

        // Exercise: the right button joins (buttons 1 + 2), then the pointer keeps moving
        gridOuterElement().dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: POINTER_ID, buttons: 3, clientX: 200, clientY: 100 }))
        moveTo(...cellCenter(5, 5))

        // Verify
        expect(selectedCells()).to.deep.equal(['1,1', '1,2', '2,1', '2,2'])
        expect(gridOuterElement().hasPointerCapture(POINTER_ID)).to.equal(false)
    })

    // A release outside the window can be lost; the next move arrives with no button held and must
    // end the drag, instead of letting it keep growing the selection
    test('a move with no button held ends a drag whose release was lost', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 6, 6)
        pressOn(cellEl(1, 1), { clientX: 40, clientY: 12 })
        moveTo(...cellCenter(2, 2))

        // Exercise
        gridOuterElement().dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: POINTER_ID, buttons: 0, clientX: 200, clientY: 100 }))
        moveTo(...cellCenter(5, 5))

        // Verify
        expect(selectedCells()).to.deep.equal(['1,1', '1,2', '2,1', '2,2'])
    })

    // Presses outside cells and headers (padding, below the last row, scrollbars) do nothing
    test('a press in empty space in the scroll area changes nothing and starts no drag', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 3, 3)
        clickOn(cellEl(2, 2))

        // Exercise
        pressOn(document.querySelector('.vv-grid-wrap') as HTMLElement, { clientX: 700, clientY: 500 })
        moveTo(...cellCenter(1, 1))

        // Verify
        expect(selectedCells()).to.deep.equal(['2,2'])
        expect(gridOuterElement().hasPointerCapture(POINTER_ID)).to.equal(false)
    })

    // Selection keys are swallowed while the button is held, so a key can't move the anchor under a drag
    test('arrow keys are ignored while the mouse button is held', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 6, 6)
        pressOn(cellEl(2, 2), { clientX: 120, clientY: 36 })
        const key = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })

        // Exercise
        gridOuterElement().dispatchEvent(key)
        const selected = selectedCells()
        release()

        // Verify
        expect(key.defaultPrevented).to.equal(true)
        expect(selected).to.deep.equal(['2,2'])
    })

    // Column resize runs on the shared drag session and never changes the selection
    test('dragging a column resize handle resizes the column and leaves the selection alone', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 3, 3)
        const header = document.querySelector('.vv-col-header[data-col="1"]') as HTMLElement
        const handle = header.querySelector('.vv-col-resize-handle') as HTMLElement

        // Exercise
        pressOn(handle, { clientX: 80, clientY: 12 })
        moveTo(130, 12)
        release()
        clock.tick(16)

        // Verify
        expect(header.style.width).to.equal('130px')
        expect(selectedCells()).to.deep.equal(['1,1'])
        expect(gridOuterElement().classList.contains('vv-col-resize-active')).to.equal(false)
    })

    // Double-clicking a resize handle fits the column to its widest cell. The grid captures the pointer
    // on press, so the browser delivers the releases and the dblclick to the grid container, not the
    // handle; the fit must still happen.
    test('double-clicking a column resize handle fits the column to its content', () => {
        // Setup: column 1 holds a 20-character value, wider than the default 80 px column
        const { host } = setupWebview()
        sendNumericResponse(host, 2, 2, 'double', [['x'.repeat(20), '1'], ['2', '3']])
        const header = document.querySelector('.vv-col-header[data-col="1"]') as HTMLElement
        const handle = header.querySelector('.vv-col-resize-handle') as HTMLElement

        // Exercise: two quick presses, as a double-click arrives under pointer capture
        pressOn(handle, { clientX: 80, clientY: 12 })
        release()
        clock.tick(100)
        pressOn(handle, { clientX: 80, clientY: 12 })
        release()
        gridOuterElement().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }))
        clock.tick(16)

        // Verify: 20 characters at 8 px plus 16 px padding
        expect(header.style.width).to.equal('176px')
        expect(selectedCells()).to.deep.equal(['1,1'])
    })

    // A real drag followed quickly by another press on the same handle is two resizes, not a
    // double-click, so the second press must start a resize rather than undo the drag with a fit
    test('a quick press after dragging a column resize handle starts a new resize', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 2, 2, 'double', [['x'.repeat(20), '1'], ['2', '3']])
        const header = document.querySelector('.vv-col-header[data-col="1"]') as HTMLElement
        const handle = header.querySelector('.vv-col-resize-handle') as HTMLElement

        // Exercise: drag to 130 px, then press again within the double-click time and drag to 140 px
        pressOn(handle, { clientX: 80, clientY: 12 })
        moveTo(130, 12)
        release()
        clock.tick(100)
        pressOn(handle, { clientX: 130, clientY: 12 })
        moveTo(140, 12)
        release()
        clock.tick(16)

        // Verify
        expect(header.style.width).to.equal('140px')
    })

    // Two presses far apart in time are two separate clicks, so neither fits the column
    test('two slow presses on a column resize handle do not fit the column', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 2, 2, 'double', [['x'.repeat(20), '1'], ['2', '3']])
        const header = document.querySelector('.vv-col-header[data-col="1"]') as HTMLElement
        const handle = header.querySelector('.vv-col-resize-handle') as HTMLElement
        const widthBefore = header.style.width

        // Exercise
        pressOn(handle, { clientX: 80, clientY: 12 })
        release()
        clock.tick(2000)
        pressOn(handle, { clientX: 80, clientY: 12 })
        release()
        clock.tick(16)

        // Verify
        expect(header.style.width).to.equal(widthBefore)
    })

    // A rebuild during a drag ends the drag and releases the pointer, so it can't run on against
    // a grid that no longer matches its saved base; what it selected is kept, clipped to the new size
    test('a size change during a drag ends the drag and keeps the clipped selection', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 6, 6)
        pressOn(cellEl(1, 1), { clientX: 40, clientY: 12 })
        moveTo(...cellCenter(3, 3))

        // Exercise: the variable shrinks to 2x2 mid-drag, then the pointer keeps moving
        sendNumericResponse(host, 2, 2)
        moveTo(...cellCenter(1, 1))

        // Verify
        expect(gridOuterElement().hasPointerCapture(POINTER_ID)).to.equal(false)
        expect(selectedCells()).to.deep.equal(['1,1', '1,2', '2,1', '2,2'])
        expect(activeDescendant()).to.equal('vv-cell-r2-c2')
    })
})

// ── Keyboard selection ───────────────────────────────────────────

suite('Variable Viewer Webview — keyboard selection', () => {
    let clock: sinon.SinonFakeTimers

    setup(() => {
        clock = sinon.useFakeTimers()
    })

    teardown(() => {
        clock.restore()
        sinon.restore()
    })

    function key (k: string, init: KeyboardEventInit): KeyboardEvent {
        const event = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })
        gridOuterElement().dispatchEvent(event)
        return event
    }

    function selectedCells (): string[] {
        clock.tick(16)
        return Array.from(document.querySelectorAll<HTMLElement>('.vv-cell-selected'))
            .map(cell => `${cell.dataset.row ?? ''},${cell.dataset.col ?? ''}`)
            .sort()
    }

    function activeDescendant (): string | null {
        clock.tick(16)
        return gridOuterElement().getAttribute('aria-activedescendant')
    }

    // Shift+Arrow grows the block from the anchor, one row or column at a time
    test('Shift+Arrow extends the selection from the anchor', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 4, 4)

        // Exercise
        key('ArrowDown', { shiftKey: true })
        key('ArrowRight', { shiftKey: true })

        // Verify
        expect(selectedCells()).to.deep.equal(['1,1', '1,2', '2,1', '2,2'])
        expect(activeDescendant()).to.equal('vv-cell-r2-c2')
    })

    // Ctrl+Shift+End extends from the anchor to the last cell
    test('Ctrl+Shift+End extends to the bottom-right cell', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 3, 3)

        // Exercise
        key('End', { ctrlKey: true, shiftKey: true })

        // Verify
        expect(selectedCells()).to.deep.equal(['1,1', '1,2', '1,3', '2,1', '2,2', '2,3', '3,1', '3,2', '3,3'])
        expect(activeDescendant()).to.equal('vv-cell-r3-c3')
    })

    // Ctrl+A selects everything and leaves the active cell where it was, as MATLAB's Variables editor does
    test('Ctrl+A selects all cells and keeps the active cell', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 2, 3)
        key('ArrowRight', {})

        // Exercise
        key('a', { ctrlKey: true })

        // Verify
        expect(selectedCells()).to.deep.equal(['1,1', '1,2', '1,3', '2,1', '2,2', '2,3'])
        expect(activeDescendant()).to.equal('vv-cell-r1-c2')
    })

    // Shift+Space makes the selected rows whole rows, shown as fully selected headers
    test('Shift+Space selects whole rows', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 3, 3)
        key('ArrowDown', { shiftKey: true })

        // Exercise
        key(' ', { shiftKey: true })
        const selected = selectedCells()
        const rowHeader = document.querySelector('.vv-row-header[data-row="2"]') as HTMLElement

        // Verify
        expect(selected).to.deep.equal(['1,1', '1,2', '1,3', '2,1', '2,2', '2,3'])
        expect(rowHeader.classList.contains('vv-header-full')).to.equal(true)
    })

    // Ctrl+Space makes the selected columns whole columns
    test('Ctrl+Space selects whole columns', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 3, 3)
        key('ArrowRight', {})

        // Exercise
        key(' ', { ctrlKey: true })

        // Verify
        expect(selectedCells()).to.deep.equal(['1,2', '2,2', '3,2'])
    })

    // Ctrl+. moves the anchor to the next corner and the active ring to the opposite one; the cells
    // selected don't change, so nothing is announced and the screen reader reads the new active cell
    test('Ctrl+. moves the active ring to the opposite corner and keeps the selection', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 3, 3)
        key('ArrowDown', { shiftKey: true })
        key('ArrowRight', { shiftKey: true })
        key('ArrowRight', { shiftKey: true })
        clock.tick(200)
        const before = selectedCells()

        // Exercise
        key('.', { ctrlKey: true })
        const after = selectedCells()
        const ring = Array.from(document.querySelectorAll<HTMLElement>('.vv-cell-active')).map(c => `${c.dataset.row ?? ''},${c.dataset.col ?? ''}`)

        // Verify: anchor (1,1) → top-right (1,3), so the active cell goes to the bottom-left (2,1)
        expect(after).to.deep.equal(before)
        expect(ring).to.deep.equal(['2,1'])
        expect(activeDescendant()).to.equal('vv-cell-r2-c1')
    })

    // Shortcuts work only while the grid has focus, so keys typed elsewhere in the webview are left alone
    test('keys dispatched outside the grid do nothing', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 3, 3)
        const outside = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })

        // Exercise
        document.body.dispatchEvent(outside)

        // Verify
        expect(outside.defaultPrevented).to.equal(false)
        expect(selectedCells()).to.deep.equal(['1,1'])
    })

    // VS Code's webview host listens on window and forwards keys to the workbench, so a handled key
    // must not reach window, while keys the grid doesn't handle (F6, Tab) must
    test('a handled key does not reach window, and F6 does', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 3, 3)
        const seen: string[] = []
        const listener = (e: KeyboardEvent): void => { seen.push(e.key) }
        window.addEventListener('keydown', listener)

        // Exercise
        key('ArrowDown', {})
        key('a', { ctrlKey: true })
        key('F6', {})
        window.removeEventListener('keydown', listener)

        // Verify
        expect(seen).to.deep.equal(['F6'])
    })

    // Copy runs from the copy event, so the Ctrl+C keydown must be left alone, whatever its letter case.
    // Preventing it would stop the browser (or VS Code's copy command) from firing that event
    test('Ctrl+C keydown is not prevented in either case, so the browser can fire the copy event', () => {
        // Setup
        const { api, host } = setupWebview()
        sendNumericResponse(host, 2, 2, 'double', [['3.14', '2.71'], ['1.41', '1.73']])

        // Exercise
        const lower = key('c', { ctrlKey: true })
        const upper = key('C', { ctrlKey: true })

        // Verify
        expect(lower.defaultPrevented).to.equal(false)
        expect(upper.defaultPrevented).to.equal(false)
        expect(instantCopies(api)).to.deep.equal([])
    })

    // WCAG 2.1.2: Tab stays captured, so the grid describes how to leave it and how to select by index
    test('the grid is described by a hidden hint that names Ctrl+G and F6', () => {
        // Setup
        const { host } = setupWebview()

        // Exercise
        sendNumericResponse(host, 2, 2)
        const describedBy = gridOuterElement().getAttribute('aria-describedby') ?? ''
        const hint = document.getElementById(describedBy)

        // Verify
        expect(hint).to.not.equal(null)
        expect(hint?.classList.contains('sr-only')).to.equal(true)
        expect(hint?.textContent).to.equal('Press Ctrl+G to select by index. Press F6 to move focus out of the grid.')
    })
})

// ── Status bar and announcements ─────────────────────────────────

suite('Variable Viewer Webview — status bar and announcements', () => {
    let clock: sinon.SinonFakeTimers

    setup(() => {
        clock = sinon.useFakeTimers()
    })

    teardown(() => {
        clock.restore()
        sinon.restore()
    })

    function cellEl (row: number, col: number): HTMLElement {
        return document.querySelector(`.vv-cell[data-row="${row}"][data-col="${col}"]`) as HTMLElement
    }

    /** Whatever the hidden regions say now; only the region written last holds text. */
    function announced (): string {
        return Array.from(document.querySelectorAll('.vv-announcer')).map(r => r.textContent ?? '').join('')
    }

    function key (k: string, init: KeyboardEventInit): void {
        gridOuterElement().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }))
    }

    function statusText (): string {
        return (document.querySelector('.vv-status-text') as HTMLElement).textContent ?? ''
    }

    // The status bar changes on every arrow key and drag move, so it must not be a live region
    test('the status bar is not a live region', () => {
        // Setup
        const { host } = setupWebview()

        // Exercise
        sendNumericResponse(host, 3, 3)
        const statusBar = document.querySelector('.vv-status-bar') as HTMLElement

        // Verify
        expect(statusBar.hasAttribute('role')).to.equal(false)
        expect(statusBar.querySelector('[role="status"]')).to.equal(null)
    })

    // A multi-cell selection shows its size first, then the indexing expression
    test('the status bar shows the size first and the expression after a drag', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 6, 6)

        // Exercise
        pressOn(cellEl(1, 1), { clientX: 40, clientY: 12 })
        moveTo(...cellCenter(3, 2))
        release()

        // Verify
        expect(statusText()).to.equal('3×2  testVar(1:3,1:2)')
    })

    // Moving a single selected cell is read from the cell's own label as focus moves, so the
    // announcer says nothing
    test('an arrow key that moves a single cell announces nothing', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 3, 3)

        // Exercise
        key('ArrowDown', {})
        clock.tick(500)

        // Verify
        expect(announced()).to.equal('')
    })

    // A keyboard change to a multi-cell selection is announced after the delay, not straight away
    test('Shift+Arrow is announced after the delay', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 3, 3)

        // Exercise
        key('ArrowDown', { shiftKey: true })
        clock.tick(100)
        const early = announced()
        clock.tick(60)

        // Verify
        expect(early).to.equal('')
        expect(announced()).to.equal('testVar range row 1 column 1 to row 2 column 1, 2 cells total')
    })

    // A held key gives one announcement, of the final selection
    test('repeated Shift+Arrow presses give one announcement of the final selection', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 5, 3)

        // Exercise
        key('ArrowDown', { shiftKey: true })
        clock.tick(50)
        key('ArrowDown', { shiftKey: true })
        clock.tick(50)
        key('ArrowDown', { shiftKey: true })
        clock.tick(200)

        // Verify
        expect(announced()).to.equal('testVar range row 1 column 1 to row 4 column 1, 4 cells total')
    })

    // A drag is announced once, when the button is released, not on every move
    test('a drag is announced once, on release', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 6, 6)
        pressOn(cellEl(1, 1), { clientX: 40, clientY: 12 })
        moveTo(...cellCenter(2, 2))
        clock.tick(500)
        const duringDrag = announced()

        // Exercise
        release()

        // Verify
        expect(duringDrag).to.equal('')
        expect(announced()).to.equal('testVar range row 1 column 1 to row 2 column 2, 4 cells total')
    })

    // Collapsing a selection by clicking its active cell doesn't move focus, so the screen reader
    // would say nothing; the cell's label is announced instead
    test('clicking the active cell inside a multi-cell selection announces the remaining cell', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 6, 6)
        pressOn(cellEl(1, 1), { clientX: 40, clientY: 12 })
        moveTo(...cellCenter(2, 2))
        release()
        clock.tick(16)

        // Exercise
        clickOn(cellEl(2, 2))

        // Verify
        expect(announced()).to.equal('testVar row 2 column 2 value 2.2')
    })

    // Clicking the single active cell again changes nothing, so nothing is said
    test('clicking the already selected single cell announces nothing', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 3, 3)

        // Exercise
        clickOn(cellEl(1, 1))
        clock.tick(500)

        // Verify
        expect(announced()).to.equal('')
    })

    // An empty selection is announced at once rather than after the usual delay
    test('Ctrl+clicking the only selected cell announces "No cells selected"', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 3, 3)

        // Exercise
        pressOn(cellEl(1, 1), { ctrlKey: true })
        release()

        // Verify
        expect(announced()).to.equal('No cells selected')
    })

    // Ctrl+A on an array says "entire array" with the total
    test('Ctrl+A announces the entire array', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 3, 3)

        // Exercise
        key('a', { ctrlKey: true })
        clock.tick(200)

        // Verify
        expect(announced()).to.equal('testVar entire array, 9 cells total')
    })

    // Tables say "entire table"
    test('Ctrl+A on a table announces the entire table', () => {
        // Setup
        const { host } = setupWebview()
        sendTableResponse(host, 2, 2, ['Name', 'Value'], [['Alice', '100'], ['Bob', '200']])

        // Exercise
        key('a', { ctrlKey: true })
        clock.tick(200)

        // Verify
        expect(announced()).to.equal('testVar entire table, 4 cells total')
    })

    // A fully loaded single cell copies at once; the result is announced by the host's reply, so the
    // webview says nothing yet, and the status bar keeps showing the selection
    test('a copy of a loaded cell sends exactly its shown text for an instant copy', () => {
        // Setup
        const { api, host } = setupWebview()
        sendNumericResponse(host, 2, 2, 'double', [['3.14', '2.71'], ['1.41', '1.73']])

        // Exercise
        const event = copyEvent()

        // Verify
        expect(instantCopies(api)).to.deep.equal([[['3.14']]])
        expect(event.defaultPrevented).to.equal(true)
        expect(statusText()).to.equal('testVar(1,1) = 3.14')
    })

    // Every selected cell is copied, not just the active cell, so the clipboard matches what the user sees selected
    test('a copy with several loaded cells selected sends all of them, in row and column order', () => {
        // Setup
        const { api, host } = setupWebview()
        sendNumericResponse(host, 2, 2, 'double', [['3.14', '2.71'], ['1.41', '1.73']])
        key('ArrowRight', { shiftKey: true })
        key('ArrowDown', { shiftKey: true })

        // Exercise
        copyEvent()

        // Verify
        expect(instantCopies(api)).to.deep.equal([[['3.14', '2.71'], ['1.41', '1.73']]])
        expect(postedOfType(api, 'copyCells')[0].summary).to.deep.equal({
            rows: 2, cols: 2, entire: false, kind: 'array', description: 'row 1 column 1 to row 2 column 2'
        })
    })

    // An active cell that isn't selected is never copied
    test('a copy with nothing selected sends nothing and announces "Nothing to copy"', () => {
        // Setup
        const { api, host } = setupWebview()
        sendNumericResponse(host, 2, 2)
        pressOn(cellEl(1, 1), { ctrlKey: true })
        release()

        // Exercise
        copyEvent()

        // Verify
        expect(instantCopies(api)).to.deep.equal([])
        expect(announced()).to.equal('Nothing to copy')
    })

    // Small copies show no notification, so the host's result comes back for the grid's live region
    test('a copy result from the host is announced in the grid', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 2, 2)

        // Exercise
        host.handleMessage({ type: 'copyAnnouncement', text: 'Copied 1 cell' })

        // Verify
        expect(announced()).to.equal('Copied 1 cell')
    })

    // Status text is rebuilt only when the selection, the name or the shown value changes, so a
    // data page arriving while the user scrolls doesn't re-format a large selection
    test('a data page that leaves the selection and its value unchanged does not re-format the status bar', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 3, 3)
        clock.tick(16)
        const spy = sinon.spy(formatterModule, 'formatStatusText')

        // Exercise: the same page arrives again
        sendNumericResponse(host, 3, 3)

        // Verify
        expect(spy.called).to.equal(false)
        expect(statusText()).to.equal('testVar(1,1) = 1.1')
    })

    // High-polling mice send many moves within one cell; they must not schedule renders
    test('pointer moves within the same cell do not schedule a render', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 6, 6)
        const [x, y] = cellCenter(2, 2)
        pressOn(cellEl(1, 1), { clientX: 40, clientY: 12 })
        moveTo(x, y)
        clock.tick(16)
        const raf = sinon.spy(global as unknown as { requestAnimationFrame: (cb: FrameRequestCallback) => number }, 'requestAnimationFrame')

        // Exercise
        moveTo(x + 5, y + 3)
        moveTo(x - 5, y - 3)
        release()

        // Verify
        expect(raf.called).to.equal(false)
    })
})

// ── Keeping the selection when data changes ──────────────────────

suite('Variable Viewer Webview — keeping the selection', () => {
    let clock: sinon.SinonFakeTimers

    setup(() => {
        clock = sinon.useFakeTimers()
    })

    teardown(() => {
        clock.restore()
        sinon.restore()
    })

    function cellEl (row: number, col: number): HTMLElement {
        return document.querySelector(`.vv-cell[data-row="${row}"][data-col="${col}"]`) as HTMLElement
    }

    function selectedCells (): string[] {
        clock.tick(16)
        return Array.from(document.querySelectorAll<HTMLElement>('.vv-cell-selected'))
            .map(cell => `${cell.dataset.row ?? ''},${cell.dataset.col ?? ''}`)
            .sort()
    }

    function gridWrapElement (): HTMLElement {
        return document.querySelector('.vv-grid-wrap') as HTMLElement
    }

    function dragCells (from: [number, number], to: [number, number]): void {
        pressOn(cellEl(from[0], from[1]), { clientX: cellCenter(from[0], from[1])[0], clientY: cellCenter(from[0], from[1])[1] })
        moveTo(...cellCenter(to[0], to[1]))
        release()
    }

    // A variable that grows keeps its selection and its scroll position, so a loop that appends
    // rows doesn't throw the user back to the top
    test('a size change of the same class keeps the selection and the scroll position', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 8, 3)
        dragCells([2, 1], [3, 2])
        const gridWrap = gridWrapElement()
        gridWrap.scrollTop = 24
        gridWrap.dispatchEvent(new Event('scroll'))
        clock.tick(16)

        // Exercise
        sendNumericResponse(host, 12, 3)

        // Verify
        expect(selectedCells()).to.deep.equal(['2,1', '2,2', '3,1', '3,2'])
        expect(gridWrapElement().scrollTop).to.equal(24)
    })

    // Rows that no longer exist are dropped from the selection; the rest stays
    test('a shrink drops only the rows that no longer exist', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 6, 3)
        dragCells([2, 1], [5, 1])

        // Exercise
        sendNumericResponse(host, 3, 3)

        // Verify
        expect(selectedCells()).to.deep.equal(['2,1', '3,1'])
    })

    // Whole columns stay whole after the variable grows, so new rows are selected too
    test('whole columns stay whole after the variable grows', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 3, 3)
        clickOn(document.querySelector('.vv-col-header[data-col="2"]') as HTMLElement)

        // Exercise
        sendNumericResponse(host, 5, 3)

        // Verify
        expect(selectedCells()).to.deep.equal(['1,2', '2,2', '3,2', '4,2', '5,2'])
    })

    // A class change shows different data, so the selection resets to (1,1) and the view to the top
    test('a class change resets the selection to (1,1) and the scroll position to the top', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 8, 3)
        dragCells([2, 1], [3, 2])
        gridWrapElement().scrollTop = 24
        gridWrapElement().dispatchEvent(new Event('scroll'))
        clock.tick(16)

        // Exercise
        sendNumericResponse(host, 8, 3, 'int32')

        // Verify
        expect(selectedCells()).to.deep.equal(['1,1'])
        expect(gridWrapElement().scrollTop).to.equal(0)
    })

    // The saved state holds the whole selection, not only one cell
    test('the saved state holds the whole selection after a drag', () => {
        // Setup
        const { api, host } = setupWebview()
        sendNumericResponse(host, 6, 6)
        api.setState.resetHistory()

        // Exercise
        dragCells([2, 2], [3, 4])
        clock.tick(300)

        // Verify
        const saved = api.setState.lastCall.args[0] as GridViewState
        expect(saved.viewport.selection).to.deep.equal({
            rows: { all: false, intervals: [{ start: 2, end: 3 }], anchor: 2, lead: 3 },
            cols: { all: false, intervals: [{ start: 2, end: 4 }], anchor: 2, lead: 4 }
        })
    })

    // A saved selection comes back when the panel is shown again, clipped to the current size
    // rather than discarded, and the active cell moves to the nearest remaining selected position
    test('a saved selection is restored and clipped to the current size', () => {
        // Setup
        const { api, host } = setupWebview()
        api.getState.returns({
            matlabClass: 'double',
            viewport: {
                scroll: { scrollTop: 0, scrollLeft: 0 },
                selection: {
                    rows: { all: false, intervals: [{ start: 2, end: 6 }], anchor: 2, lead: 6 },
                    cols: { all: true, intervals: [], anchor: 1, lead: 1 }
                }
            },
            columnWidths: []
        })

        // Exercise
        sendNumericResponse(host, 4, 2)

        // Verify
        expect(selectedCells()).to.deep.equal(['2,1', '2,2', '3,1', '3,2', '4,1', '4,2'])
        expect(gridOuterElement().getAttribute('aria-activedescendant')).to.equal('vv-cell-r4-c1')
    })

    // Showing a hidden panel again puts the grid back where the user left it, even when the active
    // cell is out of view there. The active cell is still restored, and the next arrow key scrolls to it.
    test('a restored panel keeps its scroll position, and an arrow key scrolls back to the active cell', () => {
        // Setup: the saved view is scrolled to row 101 while the active cell is row 2. The test harness
        // stubs scrollTop only after the response, so writes during the restore are recorded here
        const { api, host } = setupWebview()
        api.getState.returns({
            matlabClass: 'double',
            viewport: {
                scroll: { scrollTop: 2400, scrollLeft: 0 },
                selection: {
                    rows: { all: false, intervals: [{ start: 2, end: 2 }], anchor: 2, lead: 2 },
                    cols: { all: false, intervals: [{ start: 1, end: 1 }], anchor: 1, lead: 1 }
                }
            },
            columnWidths: []
        })
        const writes: number[] = []
        let owner: object = document.createElement('div')
        while (Object.getOwnPropertyDescriptor(owner, 'scrollTop') == null) owner = Object.getPrototypeOf(owner) as object
        const original = Object.getOwnPropertyDescriptor(owner, 'scrollTop')
        Object.defineProperty(owner, 'scrollTop', {
            configurable: true,
            get () { return 0 },
            set (value: number) { if ((this as Element).classList.contains('vv-grid-wrap')) writes.push(value) }
        })

        // Exercise: restore
        try {
            sendNumericResponse(host, 200, 2)
        } finally {
            if (original != null) Object.defineProperty(owner, 'scrollTop', original)
        }

        // Verify: the saved scroll position is the last one applied, and the active cell is restored
        expect(writes[writes.length - 1]).to.equal(2400)
        clock.tick(16)
        expect(gridOuterElement().getAttribute('aria-activedescendant')).to.equal('vv-cell-r2-c1')

        // Exercise: an arrow key from the restored view
        const gridWrap = gridWrapElement()
        gridWrap.scrollTop = 2400
        gridOuterElement().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
        clock.tick(16)

        // Verify: the grid scrolls to the new active cell, row 3
        expect(gridOuterElement().getAttribute('aria-activedescendant')).to.equal('vv-cell-r3-c1')
        expect(gridWrap.scrollTop).to.be.lessThan(2400)
    })
})

// ── Select by index ──────────────────────────────────────────────

suite('Variable Viewer Webview — select by index', () => {
    let clock: sinon.SinonFakeTimers

    setup(() => {
        clock = sinon.useFakeTimers()
    })

    teardown(() => {
        clock.restore()
        sinon.restore()
    })

    function cellEl (row: number, col: number): HTMLElement {
        return document.querySelector(`.vv-cell[data-row="${row}"][data-col="${col}"]`) as HTMLElement
    }

    function selectedCells (): string[] {
        clock.tick(16)
        return Array.from(document.querySelectorAll<HTMLElement>('.vv-cell-selected'))
            .map(cell => `${cell.dataset.row ?? ''},${cell.dataset.col ?? ''}`)
            .sort()
    }

    function key (k: string, init: KeyboardEventInit): void {
        gridOuterElement().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }))
    }

    function statusButton (): HTMLElement {
        return document.querySelector('.vv-status-text') as HTMLElement
    }

    function openRequests (api: MockApi): unknown[] {
        return api.postMessage.getCalls().map((c: sinon.SinonSpyCall) => c.args[0]).filter((m: { type?: string }) => m?.type === 'openSelectByIndex')
    }

    function announced (): string {
        return Array.from(document.querySelectorAll('.vv-announcer')).map(r => r.textContent ?? '').join('')
    }

    // Ctrl+G asks the host for the box, pre-filled with the full expression of the current selection
    test('Ctrl+G requests the box pre-filled with the current selection', () => {
        // Setup
        const { api, host } = setupWebview()
        sendNumericResponse(host, 6, 4)
        key('ArrowDown', { shiftKey: true })
        key('ArrowRight', { shiftKey: true })

        // Exercise
        key('g', { ctrlKey: true })

        // Verify
        expect(openRequests(api)).to.deep.equal([
            { type: 'openSelectByIndex', varName: 'testVar', initialValue: 'testVar(1:2,1:2)', numRows: 6, numCols: 4 }
        ])
    })

    // With nothing selected, the box starts from the active cell
    test('with nothing selected the box is pre-filled with the active cell', () => {
        // Setup
        const { api, host } = setupWebview()
        sendNumericResponse(host, 6, 4)
        clickOn(cellEl(3, 2))
        pressOn(cellEl(3, 2), { ctrlKey: true })
        release()

        // Exercise: upper-case G, as with Caps Lock on, so shortcuts don't depend on letter case
        key('G', { ctrlKey: true })

        // Verify
        expect(openRequests(api)).to.deep.equal([
            { type: 'openSelectByIndex', varName: 'testVar', initialValue: 'testVar(3,2)', numRows: 6, numCols: 4 }
        ])
    })

    // Ctrl+G is the literal Ctrl key; Cmd+G keeps meaning Find Next on macOS. A handled Ctrl+G must
    // not also run VS Code's Go to Line
    test('Cmd+G is left alone, and Ctrl+G does not reach window', () => {
        // Setup
        const { api, host } = setupWebview()
        sendNumericResponse(host, 3, 3)
        const seen: string[] = []
        const listener = (e: KeyboardEvent): void => { seen.push(`${e.ctrlKey ? 'ctrl' : 'meta'}+${e.key}`) }
        window.addEventListener('keydown', listener)

        // Exercise
        key('g', { metaKey: true })
        key('g', { ctrlKey: true })
        window.removeEventListener('keydown', listener)

        // Verify
        expect(seen).to.deep.equal(['meta+g'])
        expect(openRequests(api).length).to.equal(1)
    })

    // No box in the middle of a drag, which would leave the gesture half done under a modal box
    test('Ctrl+G during a drag opens nothing', () => {
        // Setup
        const { api, host } = setupWebview()
        sendNumericResponse(host, 3, 3)
        pressOn(cellEl(1, 1), { clientX: 40, clientY: 12 })

        // Exercise
        key('g', { ctrlKey: true })
        release()

        // Verify
        expect(openRequests(api)).to.deep.equal([])
    })

    // The status bar text is the mouse entry point; keyboard users have Ctrl+G, so it is no Tab stop
    test('the status bar is a select-by-index button that is not a Tab stop, and a click opens the box', () => {
        // Setup
        const { api, host } = setupWebview()
        sendNumericResponse(host, 3, 3)
        const button = statusButton()

        // Exercise
        button.click()

        // Verify
        expect(button.tagName).to.equal('BUTTON')
        expect(button.getAttribute('tabindex')).to.equal('-1')
        expect(button.getAttribute('title')).to.equal('Select by index (Ctrl+G)')
        expect(button.getAttribute('aria-keyshortcuts')).to.equal('Control+G')
        expect(openRequests(api).length).to.equal(1)
    })

    // With nothing selected the status bar says how to select instead of going blank
    test('with nothing selected the status bar shows the muted select-by-index hint', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 3, 3)

        // Exercise
        pressOn(cellEl(1, 1), { ctrlKey: true })
        release()

        // Verify
        expect(statusButton().textContent).to.equal('Select by index (Ctrl+G)')
        expect(statusButton().classList.contains('vv-status-placeholder')).to.equal(true)
    })

    // An accepted expression replaces the selection, the active cell is the top-left selected
    // cell and is scrolled into view, and the new selection is announced after the delay.
    // Row 30 starts below the 100 px view, so the test fails if the grid doesn't scroll to it
    test('an accepted expression selects it, scrolls to it, and announces it', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 40, 3)
        const gridWrap = document.querySelector('.vv-grid-wrap') as HTMLElement
        Object.defineProperty(gridWrap, 'clientHeight', { value: 100, configurable: true })

        // Exercise
        host.handleMessage({ type: 'selectByIndexAccepted', text: 'testVar([30, 32:33], 2:3)' })
        const scrolled = gridWrap.scrollTop
        clock.tick(200)

        // Verify: row 30 spans 696-720 px, so its bottom edge lines up with the bottom of the view
        expect(statusButton().textContent).to.equal('3×2  testVar([30,32:33],2:3)')
        expect(gridOuterElement().getAttribute('aria-activedescendant')).to.equal('vv-cell-r30-c2')
        expect(scrolled).to.equal(620)
        expect(announced()).to.equal('testVar 6 cells selected across 2 ranges: rows 30 and 32 to 33, columns 2 to 3')
    })

    // The variable shrank while the box was open; nothing changes and the user is told why
    test('an accepted expression that no longer fits changes nothing and says so', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 3, 3)

        // Exercise
        host.handleMessage({ type: 'selectByIndexAccepted', text: 'testVar(10, 1)' })

        // Verify
        expect(selectedCells()).to.deep.equal(['1,1'])
        expect(announced()).to.equal('Selection no longer fits testVar')
    })
})

// ── Context menu ─────────────────────────────────────────────────

suite('Variable Viewer Webview — context menu', () => {
    let clock: sinon.SinonFakeTimers

    setup(() => {
        clock = sinon.useFakeTimers()
    })

    teardown(() => {
        clock.restore()
        sinon.restore()
    })

    function cellEl (row: number, col: number): HTMLElement {
        return document.querySelector(`.vv-cell[data-row="${row}"][data-col="${col}"]`) as HTMLElement
    }

    function selectedCells (): string[] {
        clock.tick(16)
        return Array.from(document.querySelectorAll<HTMLElement>('.vv-cell-selected'))
            .map(cell => `${cell.dataset.row ?? ''},${cell.dataset.col ?? ''}`)
            .sort()
    }

    function announced (): string {
        return Array.from(document.querySelectorAll('.vv-announcer')).map(r => r.textContent ?? '').join('')
    }

    function menuContext (): unknown {
        return JSON.parse(gridOuterElement().getAttribute('data-vscode-context') ?? '{}')
    }

    // VS Code picks the menu items from webviewSection and passes the context to the command, which uses
    // varName to find this panel; the browser's Cut/Copy/Paste stay hidden because nothing is editable
    test('the grid carries the menu context: section, variable name, no default items', () => {
        // Setup
        const { host } = setupWebview()

        // Exercise
        sendNumericResponse(host, 2, 2)

        // Verify
        expect(menuContext()).to.deep.equal({ webviewSection: 'grid', varName: 'testVar', preventDefaultContextMenuItems: true })
    })

    // A renamed variable's menu command must still reach this panel, which the host now tracks by the new name
    test('a rename updates the variable name in the menu context', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 2, 2)

        // Exercise
        host.handleMessage({ type: 'variableRenamed', oldName: 'testVar', newName: 'renamed' })

        // Verify
        expect(menuContext()).to.deep.equal({ webviewSection: 'grid', varName: 'renamed', preventDefaultContextMenuItems: true })
    })

    // Menu Copy runs the same copy as the copy event, so both send the same cells
    test('Copy from the menu sends the same instant copy as the copy event', () => {
        // Setup
        const { api, host } = setupWebview()
        sendNumericResponse(host, 2, 2, 'double', [['3.14', '2.71'], ['1.41', '1.73']])

        // Exercise
        host.handleMessage({ type: 'copySelection' })
        copyEvent()

        // Verify
        expect(instantCopies(api)).to.deep.equal([[['3.14']], [['3.14']]])
    })

    // The menu never copies an active cell that isn't selected either
    test('Copy from the menu with nothing selected copies nothing and says so', () => {
        // Setup
        const { api, host } = setupWebview()
        sendNumericResponse(host, 2, 2)
        pressOn(cellEl(1, 1), { ctrlKey: true })
        release()

        // Exercise
        host.handleMessage({ type: 'copySelection' })

        // Verify
        expect(instantCopies(api)).to.deep.equal([])
        expect(announced()).to.equal('Nothing to copy')
    })

    // Copy as Expression sends the full, uncut selection expression and never asks MATLAB for data
    test('Copy as Expression from the menu sends the selection expression', () => {
        // Setup
        const { api, host } = setupWebview()
        sendNumericResponse(host, 4, 4)
        gridOuterElement().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true, cancelable: true }))

        // Exercise
        host.handleMessage({ type: 'copyExpressionSelection' })

        // Verify
        expect(postedOfType(api, 'copyExpression')).to.deep.equal([{ type: 'copyExpression', varName: 'testVar', expression: 'testVar(1:2,1)' }])
        expect(postedOfType(api, 'startCopy')).to.deep.equal([])
    })

    // Copy as Expression with nothing selected: nothing to express, so nothing is sent
    test('Copy as Expression with nothing selected sends nothing and says so', () => {
        // Setup
        const { api, host } = setupWebview()
        sendNumericResponse(host, 2, 2)
        pressOn(cellEl(1, 1), { ctrlKey: true })
        release()

        // Exercise
        host.handleMessage({ type: 'copyExpressionSelection' })

        // Verify
        expect(postedOfType(api, 'copyExpression')).to.deep.equal([])
        expect(announced()).to.equal('Nothing to copy')
    })

    // Menu Select All is Ctrl+A: everything selected, active cell kept, and announced at once because a
    // menu choice has no held key to wait for
    test('Select All from the menu selects every cell, keeps the active cell and announces at once', () => {
        // Setup
        const { host } = setupWebview()
        sendNumericResponse(host, 2, 2)
        clickOn(cellEl(2, 2))

        // Exercise
        host.handleMessage({ type: 'selectAll' })
        const spokenAtOnce = announced()

        // Verify
        expect(selectedCells()).to.deep.equal(['1,1', '1,2', '2,1', '2,2'])
        expect(gridOuterElement().getAttribute('aria-activedescendant')).to.equal('vv-cell-r2-c2')
        expect(spokenAtOnce).to.equal('testVar entire array, 4 cells total')
    })
})

suite('Variable Viewer Webview — copy', () => {
    teardown(() => {
        sinon.restore()
    })

    function announced (): string {
        return Array.from(document.querySelectorAll('.vv-announcer')).map(r => r.textContent ?? '').join('')
    }

    function key (k: string, init: KeyboardEventInit): KeyboardEvent {
        const event = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })
        gridOuterElement().dispatchEvent(event)
        return event
    }

    /**
     * A 100 × 2 variable with only rows 1-2 loaded, so a whole-column copy needs MATLAB. MATLAB is reported
     * connected and idle, as the panel manager does right after the webview is ready.
     */
    function partlyLoaded (host: PanelHost): void {
        sendNumericResponse(host, 100, 2, 'double', [['1', '2'], ['3', '4']])
        host.handleMessage({ type: 'matlabState', connected: true, idle: true })
    }

    // Cells that aren't loaded are fetched from MATLAB, never copied as empty strings
    test('a selection with unloaded cells is sent to the host as a sliced copy', () => {
        // Setup
        const { api, host } = setupWebview()
        partlyLoaded(host)
        key('a', { ctrlKey: true })

        // Exercise
        copyEvent()

        // Verify
        const started = postedOfType(api, 'startCopy')
        expect(started).to.have.length(1)
        expect(started[0].selection).to.deep.equal({ varName: 'testVar', numRows: 100, numCols: 2, rows: [{ start: 1, end: 100 }], cols: [{ start: 1, end: 2 }] })
        expect(started[0].progress).to.equal('afterDelay')
        expect(started[0].summary.entire).to.equal(true)
        expect(instantCopies(api)).to.deep.equal([])
    })

    // With MATLAB disconnected, unloaded data can't be fetched, so the copy is refused
    // with Copy as Expression offered instead
    test('with MATLAB disconnected, a copy that needs MATLAB is refused with the selection expression', () => {
        // Setup
        const { api, host } = setupWebview()
        partlyLoaded(host)
        host.handleMessage({ type: 'matlabState', connected: false, idle: false })
        key('a', { ctrlKey: true })

        // Exercise
        copyEvent()

        // Verify
        const refused = postedOfType(api, 'copyRefused')
        expect(refused).to.have.length(1)
        expect(refused[0].reason).to.equal('unavailable')
        expect(refused[0].expression).to.equal('testVar(:,:)')
        expect(postedOfType(api, 'startCopy')).to.deep.equal([])
    })

    // Fully loaded text needs no MATLAB, so it still copies while MATLAB is disconnected
    test('with MATLAB disconnected, loaded cells are still copied instantly', () => {
        // Setup
        const { api, host } = setupWebview()
        partlyLoaded(host)
        host.handleMessage({ type: 'matlabState', connected: false, idle: false })

        // Exercise
        copyEvent()

        // Verify
        expect(instantCopies(api)).to.deep.equal([[['1']]])
    })

    // Esc cancels this panel's running copy, and only while one is running
    test('Esc cancels a running copy and is left to VS Code once the copy has ended', () => {
        // Setup
        const { api, host } = setupWebview()
        partlyLoaded(host)
        key('a', { ctrlKey: true })
        copyEvent()

        // Exercise
        const whileRunning = key('Escape', {})
        host.handleMessage({ type: 'copyEnded' })
        const afterEnd = key('Escape', {})

        // Verify
        expect(postedOfType(api, 'cancelCopy')).to.deep.equal([{ type: 'cancelCopy', varName: 'testVar' }])
        expect(whileRunning.defaultPrevented).to.equal(true)
        expect(afterEnd.defaultPrevented).to.equal(false)
    })

    // With no copy running, Esc keeps meaning whatever VS Code makes of it
    test('Esc with no copy running is not handled', () => {
        // Setup
        const { api, host } = setupWebview()
        sendNumericResponse(host, 2, 2)

        // Exercise
        const event = key('Escape', {})

        // Verify
        expect(event.defaultPrevented).to.equal(false)
        expect(postedOfType(api, 'cancelCopy')).to.deep.equal([])
    })

    // A rename cancels the copy on the host, whose "ended" message then goes to the old name; the webview
    // must not keep treating Esc as a cancel
    test('a rename clears the running copy, so Esc goes back to VS Code', () => {
        // Setup
        const { host } = setupWebview()
        partlyLoaded(host)
        key('a', { ctrlKey: true })
        copyEvent()

        // Exercise
        host.handleMessage({ type: 'variableRenamed', oldName: 'testVar', newName: 'renamed' })
        const event = key('Escape', {})

        // Verify
        expect(event.defaultPrevented).to.equal(false)
    })

    // Copying text elsewhere in the webview (the banner, for example) must keep working
    test('a copy event with focus outside the grid is left to the browser', () => {
        // Setup
        const { api, host } = setupWebview()
        sendNumericResponse(host, 2, 2)
        const outside = document.createElement('input')
        document.body.appendChild(outside)
        outside.focus()

        // Exercise
        const event = new Event('copy', { bubbles: true, cancelable: true })
        document.dispatchEvent(event)

        // Verify
        expect(event.defaultPrevented).to.equal(false)
        expect(instantCopies(api)).to.deep.equal([])
        expect(announced()).to.equal('')
    })

    // The text sent is the text the cell shows, quotes and tabs included; quoting is the host's job
    test('table text is sent exactly as shown, including characters the clipboard will quote', () => {
        // Setup
        const { api, host } = setupWebview()
        host.handleMessage({
            type: 'variableResponse',
            varName: 'testVar',
            metadata: { dataType: 'table', size: [1, 2], isSparse: false, isTall: false },
            columns: { labels: [{ id: '1', name: 'A' }, { id: '2', name: 'B' }] },
            rendererType: 'grid',
            cells: { data: [['a\tb', '"q"']], startRow: 0, startCol: 0 }
        })
        key('a', { ctrlKey: true })

        // Exercise
        copyEvent()

        // Verify
        expect(instantCopies(api)).to.deep.equal([[['a\tb', '"q"']]])
        expect(postedOfType(api, 'copyCells')[0].summary.description).to.equal('entire table')
    })
})
