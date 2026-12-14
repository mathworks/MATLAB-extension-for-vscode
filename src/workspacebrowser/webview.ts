// Copyright 2026 The MathWorks, Inc.

// All webview UI logic in one module with exported functions for testability.
// No classes or custom elements — plain functions that operate on the DOM.

import { WorkspaceVariable, WorkspaceColumn, SavedState, ExtToWebview, WebviewToExt, WorkspaceSelectionContext } from './types'
import { getIconFilename } from './icons'
import { RowSelection } from './RowSelection'
import { PointerDragSession } from '../variableviewer/grid/PointerDragSession'
import { DragAutoScroller } from '../variableviewer/grid/DragAutoScroller'
import * as l10n from '@vscode/l10n'

// VsCodeApi is injected via init() — tests pass a mock, production uses acquireVsCodeApi()
interface VsCodeApi { postMessage: (msg: WebviewToExt) => void }

// Reads the icons base URI from the data attribute set by the provider on the body element
function getIconsBaseUri (): string {
    return document.body.dataset.iconsBaseUri ?? ''
}

function getShowingVariablesText (displayedCount: number, totalCount: number): string {
    return l10n.t({
        message: 'Showing {displayedVariableCountToken} of {totalVariableCountToken} variables. ',
        args: { displayedVariableCountToken: displayedCount, totalVariableCountToken: totalCount },
        comment: 'Status text shown when the Workspace panel displays only part of the MATLAB workspace.'
    })
}

function getChangeLimitText (): string {
    return l10n.t({
        message: 'Change limit',
        comment: 'Link text that opens the setting for the maximum number of workspace variables shown.'
    })
}

// #region Module-Level State

let vscodeApi: VsCodeApi
let columns: WorkspaceColumn[] = []
let rows: WorkspaceVariable[] = []
let sortColumn: string = ''
let sortDirection: 'asc' | 'desc' = 'asc'
let columnWidths: Record<string, number> = {}
const selection: RowSelection = new RowSelection()
// The row holding the keyboard caret. Kept separate from the selection, so the caret can move
// (Ctrl+Up/Down) without changing which variables are selected
let activeVarName: string | null = null
let focusedColName: string | null = null
let resizing: boolean = false
let mousedownInProgress: boolean = false
let pendingFocusRestore: boolean = false
let pendingDelete: PendingDelete | null = null
// Set while a row click moves focus: the click already decided the selection, so the focus handler
// must not select the row again (that would undo a Ctrl+click that deselected it)
let focusingFromClick: boolean = false
// Truncation counts from the host; the status bar uses them to offer selecting the variables hidden by the display limit
let displayedVariableCount: number = 0
let totalVariableCount: number = 0
// Re-rendering the status bar makes screen readers re-read it, so it is rebuilt only when its content changes
let lastStatusBarKey: string = ''
// A primary press on a row that may still become a drag. The pointer is captured only once the press
// passes the drag threshold: a captured pointer's click goes to the capturing element, which would keep
// plain clicks and double-clicks from reaching the cell inputs (click-to-edit, double-click-to-open)
let pendingRowPress: PendingRowPress | null = null
let rowDrag: RowDrag | null = null
let rowDragScroller: DragAutoScroller | null = null
// A drag that stays within one row ends with a click on that row, which must not collapse the dragged range.
// Cleared by the next press, so a click the browser sent elsewhere can't swallow a later one
let ignoreNextRowClick: boolean = false

interface PendingDelete {
    names: string[]
    announcement: string
}

interface PendingRowPress {
    readonly pointerId: number
    readonly startX: number
    readonly startY: number
    readonly colName: string
    // Starts the drag in the selection form the press's modifier keys asked for
    readonly beginSelection: () => void
}

interface RowDrag {
    readonly session: PointerDragSession
    readonly colName: string
    lastName: string | null
}

const RENAME_NEEDS_ONE: string = 'Rename needs one variable selected'
const EDIT_NEEDS_ONE: string = 'Editing needs one variable selected'

// Minimum delay (ms) between first and second click to enter edit mode.
// Prevents double-clicks from accidentally triggering inline editing.
const EDIT_CLICK_DELAY_MS: number = 300

// Same as the Variable Viewer, so a press turns into a drag at the same distance in both views
const DRAG_THRESHOLD_PX: number = 4
const PRIMARY_BUTTON: number = 0
// MouseEvent.buttons value when only the primary button is held
const PRIMARY_BUTTON_ONLY: number = 1

// #endregion

// #region Keyboard Bindings

type KeyAction = () => void
type KeyGuard = () => boolean

interface KeyBinding {
    key: string
    ctrlKey?: boolean
    shiftKey?: boolean
    action: KeyAction
    guard?: KeyGuard
}

function noInputEditing (): boolean {
    const active = document.activeElement as HTMLInputElement | null
    return !(active != null && active.tagName === 'INPUT' && !active.readOnly)
}

function firstColName (): string {
    return columns[0]?.name ?? 'Name'
}

function defaultColName (): string {
    return focusedColName ?? firstColName()
}

function announce (message: string): void {
    const el = document.getElementById('wsb-announcer')
    if (el == null) return
    el.textContent = ''
    requestAnimationFrame(() => { el.textContent = message })
}

function formatCount (count: number): string {
    return count.toLocaleString('en-US')
}

// Names of the rows on screen, top to bottom. The DOM is the display order, including an
// optimistic rename that the data hasn't caught up with yet.
function displayOrder (): string[] {
    const tbody = document.querySelector('.wsb-table tbody')
    if (tbody == null) return []
    const order: string[] = []
    for (const child of Array.from(tbody.children)) {
        const name = (child as HTMLElement).dataset.var
        if (name != null) order.push(name)
    }
    return order
}

// In all-variables mode the count includes variables hidden by the display limit
function selectionCount (): number {
    if (selection.mode === 'allVariables') return Math.max(totalVariableCount, rows.length)
    return selection.countShown(displayOrder())
}

function selectionAnnouncement (): string {
    if (selection.mode === 'allVariables') return `All ${formatCount(selectionCount())} variables selected`
    const names = selection.orderedNames(displayOrder())
    if (names.length === 0) return 'No variables selected'
    if (names.length === 1) return `${names[0]} selected`
    return `${formatCount(names.length)} variables selected`
}

function announceSelection (): void {
    announce(selectionAnnouncement())
}

// Rename and edit act on one variable only. With several selected, the key does nothing and the
// reason is announced so screen reader users know why
function blockedForMultiple (message: string): boolean {
    if (selectionCount() <= 1) return false
    announce(message)
    return true
}

function deleteSelection (): void {
    if (selection.mode === 'allVariables') {
        pendingDelete = { names: displayOrder(), announcement: `${formatCount(selectionCount())} variables deleted` }
        vscodeApi.postMessage({ type: 'deleteAllVariables' })
        return
    }
    const names = selection.orderedNames(displayOrder())
    if (names.length === 0) return
    const announcement = names.length === 1 ? `Variable ${names[0]} deleted` : `${formatCount(names.length)} variables deleted`
    pendingDelete = { names, announcement }
    vscodeApi.postMessage({ type: 'deleteVariables', variables: names })
}

function getFocusedCellInfo (): { tr: HTMLTableRowElement, colName: string } | null {
    const active = document.activeElement as HTMLElement | null
    if (active == null) return null
    const td = active.closest('td[data-col]')
    const tr = active.closest<HTMLTableRowElement>('tr[data-var]')
    if (td == null || tr == null) return null
    return { tr, colName: td.getAttribute('data-col')! }
}

// Moves the keyboard caret only. Callers decide what happens to the selection
function focusCell (tr: Element, colName: string): void {
    const td = tr.querySelector<HTMLElement>(`td[data-col="${CSS.escape(colName)}"]`)
    if (td != null) {
        activeVarName = tr.getAttribute('data-var')
        focusedColName = colName
        td.focus()
        const tableWrap = tr.closest('.wsb-table-wrap')
        if (tableWrap != null) {
            const thead = tableWrap.querySelector('thead') as HTMLElement | null
            const headerHeight = thead?.offsetHeight ?? 0
            const wrapRect = tableWrap.getBoundingClientRect()
            const rowRect = (tr as HTMLElement).getBoundingClientRect()
            if (rowRect.top < wrapRect.top + headerHeight) {
                tableWrap.scrollTop += rowRect.top - wrapRect.top - headerHeight
            } else if (rowRect.bottom > wrapRect.bottom) {
                tableWrap.scrollTop += rowRect.bottom - wrapRect.bottom
            }
        }
    }
}

interface RowTarget {
    tr: Element
    colName: string
}

function rowName (tr: Element): string {
    return tr.getAttribute('data-var') ?? ''
}

function firstRowTarget (): RowTarget | null {
    const first = document.querySelector('.wsb-table tbody tr')
    return first == null ? null : { tr: first, colName: firstColName() }
}

function lastRowTarget (): RowTarget | null {
    const last = document.querySelector('.wsb-table tbody tr:last-child')
    return last == null ? null : { tr: last, colName: columns[columns.length - 1]?.name ?? 'Name' }
}

// With no focused cell, Up and Down start at the first row (as before multi-select)
function targetBelow (): RowTarget | null {
    const info = getFocusedCellInfo()
    if (info == null) return firstRowTarget()
    const next = info.tr.nextElementSibling
    return next == null ? null : { tr: next, colName: info.colName }
}

function targetAbove (): RowTarget | null {
    const info = getFocusedCellInfo()
    if (info == null) return firstRowTarget()
    const prev = info.tr.previousElementSibling
    return prev == null ? null : { tr: prev, colName: info.colName }
}

function rowsPerPage (tr: HTMLTableRowElement): number {
    const tableWrap = document.querySelector<HTMLElement>('.wsb-table-wrap')
    if (tableWrap == null) return 0
    const rowHeight = tr.offsetHeight !== 0 ? tr.offsetHeight : 24
    return Math.max(1, Math.floor(tableWrap.clientHeight / rowHeight) - 1)
}

function stepRows (from: Element, count: number, step: (row: Element) => Element | null): Element {
    let target: Element = from
    for (let i = 0; i < count; i++) {
        const next = step(target)
        if (next == null) break
        target = next
    }
    return target
}

function targetPageDown (): RowTarget | null {
    const info = getFocusedCellInfo()
    if (info == null) return null
    const tr = stepRows(info.tr, rowsPerPage(info.tr), (row: Element) => row.nextElementSibling)
    return { tr, colName: info.colName }
}

function targetPageUp (): RowTarget | null {
    const info = getFocusedCellInfo()
    if (info == null) return null
    const tr = stepRows(info.tr, rowsPerPage(info.tr), (row: Element) => row.previousElementSibling)
    return { tr, colName: info.colName }
}

function moveAndSelect (target: RowTarget | null): void {
    if (target == null) return
    selection.selectOnly(rowName(target.tr))
    renderSelection()
    focusCell(target.tr, target.colName)
}

// Ctrl+Up/Down: the caret moves, the selection stays, so the keyboard can reach a row before
// toggling it with Ctrl+Space
function moveFocusOnly (target: RowTarget | null): void {
    if (target == null) return
    focusCell(target.tr, target.colName)
}

function moveAndExtend (target: RowTarget | null): void {
    if (target == null) return
    selection.selectRange(displayOrder(), rowName(target.tr))
    renderSelection()
    focusCell(target.tr, target.colName)
    announceSelection()
}

function moveRight (): void {
    const info = getFocusedCellInfo()
    if (info == null) return
    const td = info.tr.querySelector(`td[data-col="${CSS.escape(info.colName)}"]`)
    const nextTd = td?.nextElementSibling as HTMLTableCellElement | null
    const nextCol = nextTd?.getAttribute('data-col')
    if (nextCol != null) focusCell(info.tr, nextCol)
}

function moveLeft (): void {
    const info = getFocusedCellInfo()
    if (info == null) return
    const td = info.tr.querySelector(`td[data-col="${CSS.escape(info.colName)}"]`)
    const prevTd = td?.previousElementSibling as HTMLTableCellElement | null
    const prevCol = prevTd?.getAttribute('data-col')
    if (prevCol != null) focusCell(info.tr, prevCol)
}

function moveToFirstCellInRow (): void {
    const info = getFocusedCellInfo()
    if (info == null) return
    focusCell(info.tr, firstColName())
}

function moveToLastCellInRow (): void {
    const info = getFocusedCellInfo()
    if (info == null) return
    focusCell(info.tr, columns[columns.length - 1]?.name ?? 'Name')
}

// Editing a cell makes its row the only selected one, so the edit can't be mistaken for a group action
function editFocusedCell (): void {
    if (blockedForMultiple(EDIT_NEEDS_ONE)) return
    const active = document.activeElement as HTMLElement | null
    if (active == null) return
    const td = active.closest('td[data-col]') ?? (active.matches('td[data-col]') ? active : null)
    const input = td?.querySelector<HTMLInputElement>('.wsb-name-input, .wsb-value-input')
    if (input?.readOnly !== true) return
    const tr = input.closest('tr[data-var]')
    if (tr != null) {
        selection.selectOnly(rowName(tr))
        renderSelection()
    }
    enterEditMode(input)
}

function renameSelectedVariable (): void {
    if (blockedForMultiple(RENAME_NEEDS_ONE)) return
    const names = selection.orderedNames(displayOrder())
    if (names.length !== 1) return
    const input = findNameInput(names[0])
    if (input != null) enterEditMode(input)
}

function openSelection (): void {
    if (selection.mode === 'allVariables') {
        vscodeApi.postMessage({ type: 'openAllVariables' })
        return
    }
    const names = selection.orderedNames(displayOrder())
    if (names.length === 0) return
    vscodeApi.postMessage({ type: 'openVariables', variables: names })
}

// Names only, tab-separated, in display order. When every variable is selected the host copies,
// because only it has the names hidden by the display limit.
function copySelection (): void {
    if (selection.mode === 'allVariables') {
        vscodeApi.postMessage({ type: 'copyAllVariableNames' })
        announce(`Copied ${formatCount(selectionCount())} variable names`)
        return
    }
    const names = selection.orderedNames(displayOrder())
    if (names.length === 0) return
    void navigator.clipboard.writeText(names.join('\t'))
    announce(names.length === 1 ? `Copied ${names[0]}` : `Copied ${formatCount(names.length)} variable names`)
}

function toggleFocusedRow (): void {
    const info = getFocusedCellInfo()
    if (info == null) return
    selection.toggle(rowName(info.tr))
    renderSelection()
    announceSelection()
}

function selectAllShownRows (): void {
    const order = displayOrder()
    if (order.length === 0) return
    selection.selectAllShown(order)
    renderSelection()
    announceSelection()
}

function collapseSelection (): void {
    const info = getFocusedCellInfo()
    if (info == null) return
    if (selectionCount() <= 1 && selection.has(rowName(info.tr))) return
    selection.selectOnly(rowName(info.tr))
    renderSelection()
    announceSelection()
}

const KEY_BINDINGS: KeyBinding[] = [
    { key: 'c', ctrlKey: true, action: copySelection, guard: noInputEditing },
    { key: 'd', ctrlKey: true, action: openSelection, guard: noInputEditing },
    { key: 'a', ctrlKey: true, action: selectAllShownRows, guard: noInputEditing },
    { key: ' ', ctrlKey: true, action: toggleFocusedRow, guard: noInputEditing },
    { key: 'Home', ctrlKey: true, action: () => moveAndSelect(firstRowTarget()), guard: noInputEditing },
    { key: 'End', ctrlKey: true, action: () => moveAndSelect(lastRowTarget()), guard: noInputEditing },
    { key: 'Home', ctrlKey: true, shiftKey: true, action: () => moveAndExtend(firstRowTarget()), guard: noInputEditing },
    { key: 'End', ctrlKey: true, shiftKey: true, action: () => moveAndExtend(lastRowTarget()), guard: noInputEditing },
    { key: 'Delete', action: deleteSelection, guard: noInputEditing },
    { key: 'Escape', action: collapseSelection, guard: noInputEditing },
    { key: 'ArrowDown', ctrlKey: true, action: () => moveFocusOnly(targetBelow()), guard: noInputEditing },
    { key: 'ArrowUp', ctrlKey: true, action: () => moveFocusOnly(targetAbove()), guard: noInputEditing },
    { key: 'ArrowLeft', ctrlKey: true, action: moveLeft, guard: noInputEditing },
    { key: 'ArrowRight', ctrlKey: true, action: moveRight, guard: noInputEditing },
    { key: 'ArrowDown', shiftKey: true, action: () => moveAndExtend(targetBelow()), guard: noInputEditing },
    { key: 'ArrowUp', shiftKey: true, action: () => moveAndExtend(targetAbove()), guard: noInputEditing },
    { key: 'ArrowDown', action: () => moveAndSelect(targetBelow()), guard: noInputEditing },
    { key: 'ArrowUp', action: () => moveAndSelect(targetAbove()), guard: noInputEditing },
    { key: 'ArrowLeft', action: moveLeft, guard: noInputEditing },
    { key: 'ArrowRight', action: moveRight, guard: noInputEditing },
    { key: 'Home', action: moveToFirstCellInRow, guard: noInputEditing },
    { key: 'End', action: moveToLastCellInRow, guard: noInputEditing },
    { key: 'PageDown', shiftKey: true, action: () => moveAndExtend(targetPageDown()), guard: noInputEditing },
    { key: 'PageUp', shiftKey: true, action: () => moveAndExtend(targetPageUp()), guard: noInputEditing },
    { key: 'PageDown', action: () => moveAndSelect(targetPageDown()), guard: noInputEditing },
    { key: 'PageUp', action: () => moveAndSelect(targetPageUp()), guard: noInputEditing },
    { key: 'Enter', action: editFocusedCell, guard: noInputEditing },
    { key: ' ', action: editFocusedCell, guard: noInputEditing },
    { key: 'F2', action: renameSelectedVariable, guard: noInputEditing }
]

// #endregion

// #region Exported Functions

// Called once by webview-main.ts to bind event listeners and signal readiness
export function init (api: VsCodeApi): void {
    vscodeApi = api

    // Bind event delegation on the pre-existing table element created by the provider HTML
    const table = document.querySelector('.wsb-table') as HTMLTableElement
    if (table != null) {
        table.addEventListener('click', handleTableClick)
        table.addEventListener('dblclick', handleTableDblClick)
        table.addEventListener('mousedown', handleTableMouseDown)
        table.addEventListener('pointerdown', handleTablePointerDown)
        table.addEventListener('focusin', handleFocusIn)
        table.addEventListener('focusout', handleFocusOut)
        table.addEventListener('contextmenu', handleTableContextMenu)

        // WAI-ARIA grid pattern: tbody is the single Tab stop for the data area.
        // Individual cell inputs use tabIndex=-1 so Tab skips them; arrow keys
        // handle all intra-grid navigation. When tbody receives focus (via Tab),
        // we delegate to the last-focused cell, the last active row, the first selected row, or the first row.
        const tbody = table.querySelector('tbody')
        if (tbody != null) {
            tbody.setAttribute('tabindex', '0')
            tbody.addEventListener('focus', () => {
                if (mousedownInProgress) return
                const info = getFocusedCellInfo()
                if (info != null) {
                    focusCell(info.tr, info.colName)
                    return
                }
                const restoreName = activeVarName ?? selection.orderedNames(displayOrder())[0] ?? null
                const restoreRow = restoreName == null ? null : tbody.querySelector(`tr[data-var="${CSS.escape(restoreName)}"]`)
                const target = restoreRow ?? tbody.querySelector('tr')
                if (target != null) focusCell(target, defaultColName())
            })
        }

        // The scroll area outlives every table rebuild, so it holds the drag's pointer capture
        const tableWrap = table.closest<HTMLElement>('.wsb-table-wrap')
        if (tableWrap != null) {
            tableWrap.addEventListener('pointermove', handlePendingRowPressMove)
            tableWrap.addEventListener('pointerup', cancelPendingRowPress)
            // A mouse wheel during a drag moves the rows under a still pointer; re-hit-test so the range keeps up
            tableWrap.addEventListener('scroll', () => rowDragScroller?.refreshFromLastPointer())
            rowDragScroller = new DragAutoScroller(tableWrap, extendRowDragTo)
        }
    }

    document.addEventListener('mousedown', () => { mousedownInProgress = true }, true)
    document.addEventListener('mouseup', () => { mousedownInProgress = false }, true)

    // Handle keyboard shortcuts via the dispatch table
    document.addEventListener('keydown', handleDocumentKeydown)

    // When VS Code activates this webview (e.g. Ctrl+0), focus lands on <body>.
    // Redirect to the grid so the user starts on the data, not a secondary element.
    window.addEventListener('focus', () => {
        if (document.activeElement === document.body || document.activeElement === document.documentElement) {
            const tbody = document.querySelector<HTMLElement>('.wsb-table tbody')
            // Native scroll-into-view aligns tbody's top with the scroll container, which sits
            // under the sticky header and shifts rows by one. The tbody focus listener scrolls
            // the target cell into view itself, so the native scroll is never needed.
            tbody?.focus({ preventScroll: true })
        }
    })

    // Listen for messages from the extension host
    window.addEventListener('message', (e: MessageEvent) => {
        handleMessage(e.data as ExtToWebview)
    })

    // Signal readiness so the provider sends cached data
    vscodeApi.postMessage({ type: 'ready' })
}

// Dispatches inbound messages from the extension host
export function handleMessage (msg: ExtToWebview): void {
    switch (msg.type) {
        case 'setData': onSetData(msg.rows); break
        case 'setColumns': onSetColumns(msg.columns); break
        case 'setState': onSetState(msg.state); break
        case 'setTruncationInfo': onSetTruncationInfo(msg.displayedCount, msg.totalCount); break
        case 'themeChanged': onThemeChanged(); break
        case 'operationError': onOperationError(msg); break
        case 'sortFromContextMenu': onSortFromContextMenu(msg.column, msg.direction); break
        case 'focusValueInput': onFocusValueInput(msg.variable); break
        case 'focusNameInput': onFocusNameInput(msg.variable); break
        case 'deleteSelection': deleteSelection(); break
        case 'deleteCancelled': pendingDelete = null; break
        case 'openSelection': openSelection(); break
    }
}

// Full table rebuild from current module-level state
export function renderTable (): void {
    const table = document.querySelector('.wsb-table') as HTMLTableElement
    if (table == null) return

    const thead = table.querySelector('thead') as HTMLTableSectionElement
    const tbody = table.querySelector('tbody') as HTMLTableSectionElement

    // Capture scroll position before clearing so it can be restored after rebuild
    const tableWrap = table.closest('.wsb-table-wrap')
    const scrollTop = tableWrap?.scrollTop ?? 0

    thead.innerHTML = ''
    tbody.innerHTML = ''

    if (columns.length === 0) return

    table.setAttribute('aria-rowcount', String(rows.length))
    table.setAttribute('aria-colcount', String(columns.length))

    // ── Build Header Row ─────────────────────────────────────────
    const headerRow = document.createElement('tr')
    headerRow.setAttribute('role', 'row')
    for (let i = 0; i < columns.length; i++) {
        const th = createHeaderCell(columns[i])
        th.setAttribute('aria-colindex', String(i + 1))
        headerRow.appendChild(th)
    }
    thead.appendChild(headerRow)

    // ── Build Data Rows ──────────────────────────────────────────
    for (const row of rows) {
        const tr = createDataRow(row)
        tbody.appendChild(tr)
    }

    if (rows.length === 0) {
        announce('No variables in workspace')
    }

    renderSelection()

    // Restore scroll position after rebuild (clamped to the new scroll range)
    if (tableWrap != null) {
        tableWrap.scrollTop = Math.min(scrollTop, tableWrap.scrollHeight - tableWrap.clientHeight)
    }
}

// Clears all module-level state — called in test teardown to prevent leakage
export function resetState (): void {
    columns = []
    rows = []
    sortColumn = ''
    sortDirection = 'asc'
    columnWidths = {}
    selection.clear()
    activeVarName = null
    focusedColName = null
    resizing = false
    pendingDelete = null
    pendingFocusRestore = false
    displayedVariableCount = 0
    totalVariableCount = 0
    lastStatusBarKey = ''
    rowDrag?.session.end()
    rowDrag = null
    rowDragScroller?.stop()
    rowDragScroller = null
    pendingRowPress = null
    ignoreNextRowClick = false
}

// Returns a snapshot of current state for test assertions
export function getState (): {
    columns: WorkspaceColumn[]
    rows: WorkspaceVariable[]
    sortColumn: string
    sortDirection: 'asc' | 'desc'
    columnWidths: Record<string, number>
    selectedNames: string[]
    selectionMode: 'shown' | 'allVariables'
    activeVarName: string | null
    focusedColName: string | null
} {
    const selectedNames = selection.orderedNames(displayOrder())
    return { columns, rows, sortColumn, sortDirection, columnWidths, selectedNames, selectionMode: selection.mode, activeVarName, focusedColName }
}

// #endregion

// #region Message Handlers

function onSetData (newRows: WorkspaceVariable[]): void {
    const oldRows = rows
    rows = newRows

    const newOrder = newRows.map((r: WorkspaceVariable) => r.name)
    const deletedIndex = takeFinishedDeleteIndex(oldRows, newOrder)
    const deletedSelected = deletedIndex >= 0
    selection.retain(newOrder)
    if (activeVarName != null && !newOrder.includes(activeVarName)) activeVarName = null

    const activeHeader = (document.activeElement as HTMLElement | null)?.closest('th[data-col]') as HTMLElement | null
    const activeHeaderCol = activeHeader?.getAttribute('data-col') ?? null

    if (canPatchInPlace(oldRows, newRows)) {
        patchRows(newRows)
    } else {
        renderTable()
    }

    if (activeHeaderCol != null) {
        const newTh = document.querySelector<HTMLElement>(`.wsb-table thead th[data-col="${CSS.escape(activeHeaderCol)}"]`)
        if (newTh != null) newTh.focus()
    } else if (deletedSelected && newRows.length > 0) {
        // The row now sitting where the first deleted row was becomes the focused, only selected row,
        // so the keyboard user stays at the same place in the list
        const tbody = document.querySelector('.wsb-table tbody')
        if (tbody != null) {
            const targetIndex = Math.min(deletedIndex, newRows.length - 1)
            const targetRow = tbody.children[targetIndex]
            if (targetRow != null) moveAndSelect({ tr: targetRow, colName: defaultColName() })
        }
    } else if (pendingFocusRestore) {
        pendingFocusRestore = false
        const restoreName = activeVarName ?? selection.orderedNames(newOrder)[0] ?? null
        const tbody = document.querySelector('.wsb-table tbody')
        const targetRow = restoreName == null ? null : tbody?.querySelector(`tr[data-var="${CSS.escape(restoreName)}"]`)
        if (targetRow != null) focusCell(targetRow, defaultColName())
    }
}

// When a refresh shows that a delete from this browser finished, announces it and returns the
// old position of the first deleted row. Returns -1 when no pending delete finished.
function takeFinishedDeleteIndex (oldRows: WorkspaceVariable[], newOrder: string[]): number {
    if (pendingDelete == null) return -1
    const remaining = new Set<string>(newOrder)
    let firstIndex = -1
    for (let i = 0; i < oldRows.length; i++) {
        if (pendingDelete.names.includes(oldRows[i].name) && !remaining.has(oldRows[i].name)) {
            firstIndex = i
            break
        }
    }
    if (firstIndex < 0) return -1
    announce(pendingDelete.announcement)
    pendingDelete = null
    return firstIndex
}

function onSetColumns (newColumns: WorkspaceColumn[]): void {
    columns = newColumns
    renderTable()
}

// Merges incoming persisted state into module state and re-renders
function onSetState (state: SavedState): void {
    if (state.columnWidths != null) columnWidths = state.columnWidths
    if (state.sortColumn != null) sortColumn = state.sortColumn
    if (state.sortDirection != null) sortDirection = state.sortDirection
    renderTable()
}

// Shows or hides the truncation status bar below the table
function onSetTruncationInfo (displayedCount: number, totalCount: number): void {
    displayedVariableCount = displayedCount
    totalVariableCount = totalCount
    // Nothing is hidden any more, so "all variables" and "all shown" are the same selection
    if (displayedCount >= totalCount && selection.mode === 'allVariables') {
        selection.selectAllShown(displayOrder())
        renderSelection()
    }
    renderStatusBar()
}

function renderStatusBar (): void {
    const statusBar = document.querySelector('.wsb-status-bar') as HTMLElement
    if (statusBar == null) return

    if (displayedVariableCount >= totalVariableCount) {
        statusBar.style.display = 'none'
        lastStatusBarKey = ''
        return
    }

    const allVariables = selection.mode === 'allVariables'
    const allShownSelected = !allVariables && rows.length > 0 && selection.countShown(displayOrder()) === rows.length
    const key = `${displayedVariableCount}/${totalVariableCount}/${String(allVariables)}/${String(allShownSelected)}`
    if (key === lastStatusBarKey && statusBar.style.display !== 'none') return
    lastStatusBarKey = key

    // Re-rendering removes the focused link; focus moves to the link that replaces it
    const hadFocus = statusBar.contains(document.activeElement)
    statusBar.innerHTML = ''
    // The display limit and the selection are separate facts, so each gets its own line; on one line a
    // narrow sidebar cut off the selection link, which came last
    const limitLine = createStatusLine()
    limitLine.appendChild(createStatusText(getShowingVariablesText(displayedVariableCount, totalVariableCount)))
    limitLine.appendChild(createStatusLink(getChangeLimitText(), () => vscodeApi.postMessage({ type: 'openMaxVariablesSetting' })))
    statusBar.appendChild(limitLine)
    if (allVariables) {
        // No link to leave the mode: clicking a row, Esc or an arrow key already does, and in MATLAB
        // "clear" means delete, so a "Clear selection" link read as deleting the variables
        const selectionLine = createStatusLine()
        selectionLine.appendChild(createStatusText(l10n.t({
            message: 'All {totalVariableCountToken} variables selected.',
            args: { totalVariableCountToken: formatCount(totalVariableCount) },
            comment: 'Status text shown when every variable in the MATLAB workspace is selected, including ones the Workspace panel does not display.'
        })))
        statusBar.appendChild(selectionLine)
    } else if (allShownSelected) {
        const selectionLine = createStatusLine()
        selectionLine.appendChild(createStatusLink(l10n.t({
            message: 'Select all {totalVariableCountToken} variables',
            args: { totalVariableCountToken: formatCount(totalVariableCount) },
            comment: 'Link text that extends the selection to every variable in the MATLAB workspace, including ones the Workspace panel does not display.'
        }), selectAllVariables))
        statusBar.appendChild(selectionLine)
    }
    statusBar.style.display = 'block'
    if (hadFocus) {
        const links = statusBar.querySelectorAll<HTMLElement>('.wsb-status-link')
        links[links.length - 1]?.focus()
    }
}

function createStatusLine (): HTMLDivElement {
    const line = document.createElement('div')
    line.className = 'wsb-status-line'
    return line
}

function createStatusText (content: string): HTMLSpanElement {
    const span = document.createElement('span')
    span.textContent = content
    return span
}

function createStatusLink (label: string, action: () => void): HTMLAnchorElement {
    const link = document.createElement('a')
    link.textContent = label
    link.href = '#'
    link.className = 'wsb-status-link'
    link.addEventListener('click', (e: MouseEvent) => {
        e.preventDefault()
        action()
    })
    return link
}

function selectAllVariables (): void {
    selection.selectAllVariables(displayOrder())
    renderSelection()
    announceSelection()
}

// Handles errors from failed extension-side operations
function onOperationError (msg: { operation: string, variable: string, message: string }): void {
    // A failed delete cleared nothing, so a variable that disappears later must not count as this delete
    if (msg.operation === 'delete') pendingDelete = null
    if (msg.operation === 'editValue') {
        revertWithErrorFlash(findValueInput(msg.variable))
    } else if (msg.operation === 'rename') {
        revertRenameWithErrorFlash(msg.variable)
    }
    announce(`${msg.operation} failed: ${msg.message}`)
}

// Reverts a failed rename: finds the input by its stashed original name,
// undoes the optimistic data-var update, and shows the error flash.
function revertRenameWithErrorFlash (originalName: string): void {
    const input = findNameInput(originalName) ??
        document.querySelector<HTMLInputElement>(`.wsb-name-input[data-original-value="${CSS.escape(originalName)}"]`)
    if (input == null) return
    const tr = input.closest('tr')
    if (tr != null) {
        const attemptedName = tr.dataset.var
        if (attemptedName != null && attemptedName !== originalName) {
            selection.rename(attemptedName, originalName)
            if (activeVarName === attemptedName) activeVarName = originalName
        }
        tr.dataset.var = originalName
        const context = JSON.parse(tr.getAttribute('data-vscode-context') ?? '{}')
        context.varName = originalName
        tr.setAttribute('data-vscode-context', JSON.stringify(context))
    }
    input.setAttribute('aria-label', `Name of variable ${originalName}`)
    revertWithErrorFlash(input)
    renderSelection()
}

// Reverts an input to its stashed original value and shows a transient red border
function revertWithErrorFlash (input: HTMLInputElement | null): void {
    if (input == null) return
    input.value = input.dataset.originalValue ?? ''
    input.classList.add('wsb-value-error')
    setTimeout(() => input.classList.remove('wsb-value-error'), 2000)
}

// Updates icon paths when the VS Code color theme changes
function onThemeChanged (): void {
    const isDark = document.body.classList.contains('vscode-dark')
    const icons = document.querySelectorAll<HTMLImageElement>('.wsb-icon')
    icons.forEach((img) => {
        const iconFile = getIconFilename(img.alt)
        img.src = `${getIconsBaseUri()}/icons/${isDark ? 'dark' : 'light'}/${iconFile}`
    })
}

// Applies a sort triggered from the VS Code native context menu
function onSortFromContextMenu (column: string, direction: 'asc' | 'desc'): void {
    sortColumn = column
    sortDirection = direction
    updateSortIndicators()
    notifyStateChanged()
    const col = columns.find((c: WorkspaceColumn) => c.name === column)
    announce(`Sorted by ${col?.label ?? column}, ${direction === 'asc' ? 'ascending' : 'descending'}`)
}

function setInputReadonly (input: HTMLInputElement): void {
    input.readOnly = true
    input.setAttribute('aria-hidden', 'true')
    input.setAttribute('role', 'none')
}

function clearInputReadonly (input: HTMLInputElement): void {
    input.readOnly = false
    input.removeAttribute('aria-hidden')
    input.removeAttribute('role')
}

// First click records a timestamp; second click enters edit mode only after a delay
function addEditClickHandler (input: HTMLInputElement): void {
    input.addEventListener('click', (e: MouseEvent) => {
        if (e.ctrlKey || e.metaKey || e.shiftKey) {
            delete input.dataset.editReady
            return
        }
        const readyTime = Number(input.dataset.editReady ?? '0')
        if (readyTime > 0 && input.readOnly && Date.now() - readyTime >= EDIT_CLICK_DELAY_MS) {
            enterEditMode(input)
        } else if (readyTime === 0) {
            input.dataset.editReady = String(Date.now())
        }
    })
}

// Double-click opens the Variable Viewer
function addOpenOnDblClick (input: HTMLInputElement, varName: string): void {
    input.addEventListener('dblclick', () => {
        delete input.dataset.editReady
        vscodeApi.postMessage({ type: 'openVariable', variable: varName })
    })
}

// Only handle Enter/Escape when actively editing — let readonly state bubble to the document handler
function addEditKeyHandler (input: HTMLInputElement): void {
    input.addEventListener('keydown', (e: KeyboardEvent) => {
        if (input.readOnly) return
        if (e.key === 'Enter') {
            e.stopPropagation()
            input.setSelectionRange(0, 0)
            input.blur();
            (input.closest('td') as HTMLElement)?.focus()
        } else if (e.key === 'Escape') {
            e.stopPropagation()
            announce('Edit cancelled')
            input.value = input.dataset.originalValue ?? ''
            input.setSelectionRange(0, 0)
            input.blur();
            (input.closest('td') as HTMLElement)?.focus()
        }
    })
}

// Transitions an input from readonly display to active edit mode.
// Stashes the current value for revert-on-Escape and selects all text.
function enterEditMode (input: HTMLInputElement): void {
    clearInputReadonly(input)
    input.dataset.originalValue = input.value
    input.focus()
    input.select()
    const label = input.classList.contains('wsb-name-input') ? 'name' : 'value'
    const varName = input.dataset.varName ?? ''
    announce(`Editing ${label} of ${varName}`)
}

// Focuses the Value input for a variable, entering edit mode
function onFocusValueInput (variable: string): void {
    if (blockedForMultiple(EDIT_NEEDS_ONE)) return
    const input = findValueInput(variable)
    if (input != null) {
        enterEditMode(input)
    }
}

// Focuses the Name input for a variable, entering edit mode
function onFocusNameInput (variable: string): void {
    if (blockedForMultiple(RENAME_NEEDS_ONE)) return
    const input = findNameInput(variable)
    if (input != null) {
        enterEditMode(input)
    }
}

// #endregion

// #region Table Construction

function updateSortIndicators (): void {
    const headers = document.querySelectorAll('.wsb-table thead th')
    for (const th of headers) {
        const colName = th.getAttribute('data-col')
        const icon = th.querySelector('.wsb-sort-icon')
        if (icon == null) continue

        if (colName === sortColumn) {
            th.classList.add('wsb-sorted')
            icon.textContent = sortDirection === 'asc' ? ' ▲' : ' ▼'
            th.setAttribute('aria-sort', sortDirection === 'asc' ? 'ascending' : 'descending')
        } else {
            th.classList.remove('wsb-sorted')
            icon.textContent = ' ▲'
            th.removeAttribute('aria-sort')
        }
    }
}

// #region Header Cell Creation

// Builds a single header cell: label, sort indicator, resizer handle, and persisted width
function createHeaderCell (col: WorkspaceColumn): HTMLTableCellElement {
    const th = document.createElement('th')
    th.setAttribute('role', 'columnheader')
    th.setAttribute('data-col', col.name)

    th.setAttribute('tabindex', '-1')

    if (col.sortable) {
        th.style.cursor = 'pointer'
        if (sortColumn === col.name) {
            th.setAttribute('aria-sort', sortDirection === 'asc' ? 'ascending' : 'descending')
        }
    }

    th.addEventListener('keydown', (e: KeyboardEvent) => {
        if ((e.key === 'Enter' || e.key === ' ') && col.sortable) {
            e.preventDefault()
            if (sortColumn === col.name) {
                sortDirection = sortDirection === 'asc' ? 'desc' : 'asc'
            } else {
                sortColumn = col.name
                sortDirection = 'asc'
            }
            updateSortIndicators()
            notifyStateChanged()
            announce(`Sorted by ${col.label}, ${sortDirection === 'asc' ? 'ascending' : 'descending'}`)
        } else if (e.key === 'ArrowRight') {
            e.preventDefault()
            const next = th.nextElementSibling as HTMLElement | null
            if (next != null) {
                focusedColName = next.getAttribute('data-col')
                next.focus()
            }
        } else if (e.key === 'ArrowLeft') {
            e.preventDefault()
            const prev = th.previousElementSibling as HTMLElement | null
            if (prev != null) {
                focusedColName = prev.getAttribute('data-col')
                prev.focus()
            }
        }
    })

    // VS Code reads this attribute for context menu when clauses
    th.setAttribute('data-vscode-context', JSON.stringify({
        webviewSection: col.sortable ? 'header' : 'header-nosort',
        columnName: col.name,
        preventDefaultContextMenuItems: true
    }))

    const labelSpan = document.createElement('span')
    labelSpan.textContent = col.label
    th.appendChild(labelSpan)

    if (col.sortable) {
        const sortIcon = document.createElement('span')
        sortIcon.className = 'wsb-sort-icon'
        sortIcon.setAttribute('aria-hidden', 'true')
        if (sortColumn === col.name) {
            th.classList.add('wsb-sorted')
            sortIcon.textContent = sortDirection === 'asc' ? ' ▲' : ' ▼'
        } else {
            sortIcon.textContent = ' ▲'
        }
        th.appendChild(sortIcon)
    }

    if (col.resizable) {
        const resizerDiv = document.createElement('div')
        resizerDiv.className = 'wsb-resizer'
        resizerDiv.addEventListener('mousedown', (e: MouseEvent) => {
            startColumnResize(e, th, col.name)
        })
        th.appendChild(resizerDiv)
    }

    // Restore persisted width with triple-constraint to prevent table-layout rebalancing
    if (columnWidths[col.name] != null) {
        const w = `${columnWidths[col.name]}px`
        th.style.width = w
        th.style.minWidth = w
        th.style.maxWidth = w
        th.classList.add('wsb-manually-resized')
    }

    return th
}

// #endregion

// #region Data Row Creation

function createDataRow (row: WorkspaceVariable): HTMLTableRowElement {
    const tr = document.createElement('tr')
    tr.setAttribute('role', 'row')
    tr.setAttribute('data-var', row.name)

    // VS Code reads this attribute for context menu when clauses
    tr.setAttribute('data-vscode-context', JSON.stringify({
        webviewSection: 'row',
        varName: row.name,
        preventDefaultContextMenuItems: true
    }))

    if (selection.has(row.name)) {
        tr.classList.add('wsb-selected')
        tr.setAttribute('aria-selected', 'true')
    } else {
        tr.setAttribute('aria-selected', 'false')
    }

    for (let i = 0; i < columns.length; i++) {
        const col = columns[i]
        const td = document.createElement('td')
        td.setAttribute('data-col', col.name)
        td.setAttribute('tabindex', '-1')
        td.setAttribute('aria-colindex', String(i + 1))

        td.setAttribute('role', 'gridcell')

        if (col.name === 'Name') {
            createNameCell(td, row)
        } else if (col.name === 'Value') {
            createValueCell(td, row)
        } else {
            createTextCell(td, row, col.name)
        }

        // Restore persisted width with triple-constraint to match header cells
        if (columnWidths[col.name] != null) {
            const w = `${columnWidths[col.name]}px`
            td.style.width = w
            td.style.minWidth = w
            td.style.maxWidth = w
        }

        tr.appendChild(td)
    }

    return tr
}

// Name column: type icon + editable input (click-when-focused enters edit mode, double-click opens Variable Viewer)
function createNameCell (td: HTMLTableCellElement, row: WorkspaceVariable): void {
    td.setAttribute('aria-label', row.name)
    td.setAttribute('aria-roledescription', 'editable cell')

    const iconLabel = document.createElement('div')
    iconLabel.className = 'wsb-icon-label'

    const img = document.createElement('img')
    img.className = 'wsb-icon'
    const iconFile = getIconFilename(row.fields.Class ?? '')
    const isDark = document.body.classList.contains('vscode-dark')
    img.src = `${getIconsBaseUri()}/icons/${isDark ? 'dark' : 'light'}/${iconFile}`
    img.alt = ''

    const input = document.createElement('input')
    input.type = 'text'
    input.size = 1
    input.className = 'wsb-name-input'
    input.tabIndex = -1
    input.value = row.name
    setInputReadonly(input)
    input.dataset.varName = row.name
    input.dataset.originalValue = row.name

    addEditClickHandler(input)
    addOpenOnDblClick(input, row.name)

    // Commit rename on blur if the name changed, then return to readonly
    input.addEventListener('blur', () => {
        delete input.dataset.editReady
        const newName = input.value.trim()
        const originalName = input.dataset.originalValue ?? ''
        input.classList.remove('wsb-value-error')
        setInputReadonly(input)

        // Reject empty names — revert without a server round-trip
        if (newName === '') {
            input.value = originalName
            return
        }

        if (newName !== originalName) {
            // Optimistically update the row's data attributes so context menu
            // actions target the new name before the server sends refreshed data
            const tr = input.closest('tr')
            if (tr != null) {
                tr.dataset.var = newName
                const context = JSON.parse(tr.getAttribute('data-vscode-context') ?? '{}')
                context.varName = newName
                tr.setAttribute('data-vscode-context', JSON.stringify(context))
            }
            input.dataset.varName = newName
            td.setAttribute('aria-label', newName)
            selection.rename(originalName, newName)
            activeVarName = newName
            pendingFocusRestore = true
            renderSelection()

            vscodeApi.postMessage({ type: 'renameVariable', variable: originalName, newName })
            announce(`Renamed to ${newName}`)
        }
    })

    addEditKeyHandler(input)

    iconLabel.appendChild(img)
    iconLabel.appendChild(input)
    td.appendChild(iconLabel)
}

// Value column: editable input (click-when-focused enters edit mode, double-click opens Variable Viewer)
function createValueCell (td: HTMLTableCellElement, row: WorkspaceVariable): void {
    td.setAttribute('aria-label', row.fields.Value ?? '')
    td.setAttribute('aria-roledescription', 'editable cell')

    const input = document.createElement('input')
    input.type = 'text'
    input.size = 1
    input.className = 'wsb-value-input'
    input.tabIndex = -1
    input.value = row.fields.Value ?? ''
    setInputReadonly(input)
    input.dataset.varName = row.name
    input.dataset.originalValue = row.fields.Value ?? ''

    addEditClickHandler(input)
    addOpenOnDblClick(input, row.name)

    // Commit edit on blur if the value changed, then return to readonly
    input.addEventListener('blur', () => {
        delete input.dataset.editReady
        const newValue = input.value
        const originalValue = input.dataset.originalValue ?? ''
        setInputReadonly(input)
        if (newValue !== originalValue) {
            td.setAttribute('aria-label', newValue)
            vscodeApi.postMessage({ type: 'editValue', variable: row.name, newValue })
            announce('Value changed')
        }
    })

    addEditKeyHandler(input)

    td.appendChild(input)
}

// Non-interactive columns (Class, Size): readonly input with size=1 for consistent table layout.
// Double-click opens the Variable Viewer for the row's variable.
function createTextCell (td: HTMLTableCellElement, row: WorkspaceVariable, colName: string): void {
    td.setAttribute('aria-label', row.fields[colName] ?? '')

    const input = document.createElement('input')
    input.type = 'text'
    input.size = 1
    input.className = 'wsb-text-input'
    setInputReadonly(input)
    input.tabIndex = -1
    input.value = row.fields[colName] ?? ''

    input.addEventListener('dblclick', () => {
        vscodeApi.postMessage({ type: 'openVariable', variable: row.name })
    })

    td.appendChild(input)
}

// #endregion

// #region Incremental DOM Patching

// Checks whether the incoming data can be patched in-place without a full rebuild.
// Data arrives pre-sorted from the extension host, so we compare row identity directly.
function canPatchInPlace (oldRows: WorkspaceVariable[], newRows: WorkspaceVariable[]): boolean {
    if (columns.length === 0) return false
    if (oldRows.length !== newRows.length) return false

    const tbody = document.querySelector('.wsb-table tbody')
    if (tbody == null || tbody.children.length !== oldRows.length) return false

    for (let i = 0; i < oldRows.length; i++) {
        if (oldRows[i].name !== newRows[i].name) return false
    }

    return true
}

// Patches individual cells in-place rather than rebuilding the entire table.
// Preserves active edit state by skipping focused value inputs.
function patchRows (sortedRows: WorkspaceVariable[]): void {
    const tbody = document.querySelector('.wsb-table tbody') as HTMLTableSectionElement
    if (tbody == null) return

    for (let i = 0; i < sortedRows.length; i++) {
        const row = sortedRows[i]
        const tr = tbody.children[i] as HTMLTableRowElement
        if (tr == null) continue

        for (const col of columns) {
            const td = tr.querySelector(`td[data-col="${CSS.escape(col.name)}"]`) as HTMLTableCellElement
            if (td == null) continue

            if (col.name === 'Name') {
                // Patch icon if the variable's class changed
                const img = td.querySelector<HTMLImageElement>('.wsb-icon')
                if (img != null) {
                    const iconFile = getIconFilename(row.fields.Class ?? '')
                    const isDark = document.body.classList.contains('vscode-dark')
                    const newSrc = `${getIconsBaseUri()}/icons/${isDark ? 'dark' : 'light'}/${iconFile}`
                    if (img.src !== newSrc) {
                        img.src = newSrc
                        img.alt = ''
                    }
                }
                // Skip patching name input if the user is actively editing
                const nameInput = td.querySelector<HTMLInputElement>('.wsb-name-input')
                if (nameInput != null && document.activeElement !== nameInput) {
                    if (nameInput.value !== row.name) {
                        nameInput.value = row.name
                        nameInput.dataset.originalValue = row.name
                        nameInput.dataset.varName = row.name
                        td.setAttribute('aria-label', row.name)
                    }
                }
            } else if (col.name === 'Value') {
                // Skip patching if the user is actively editing this input
                const input = td.querySelector<HTMLInputElement>('.wsb-value-input')
                if (input != null && document.activeElement !== input) {
                    const newValue = row.fields.Value ?? ''
                    if (input.value !== newValue) {
                        input.value = newValue
                        input.dataset.originalValue = newValue
                        td.setAttribute('aria-label', newValue)
                    }
                }
            } else {
                const newText = row.fields[col.name] ?? ''
                const input = td.querySelector<HTMLInputElement>('.wsb-text-input')
                if (input != null && input.value !== newText) {
                    input.value = newText
                    td.setAttribute('aria-label', newText)
                }
            }
        }
    }
}

// #endregion
// #endregion

// #region Event Handlers

// Suppress native focus and text selection for presses on readonly inputs. Without this, a press
// would focus the input and dragging would highlight its text instead of selecting rows, and the
// second mousedown of a double-click would flash a text highlight before the dblclick handler fires.
// The click handler focuses the input instead. An input being edited keeps the native behaviour.
function handleTableMouseDown (e: MouseEvent): void {
    const target = e.target as HTMLElement
    // A modifier click changes the selection. Without this, the browser would also focus the
    // readonly input and extend a text selection inside it; the click handler focuses the cell.
    const modified = e.ctrlKey || e.metaKey || e.shiftKey
    if (modified && target.closest('tr[data-var]') != null) {
        e.preventDefault()
        return
    }
    if (target.tagName === 'INPUT' && (target as HTMLInputElement).readOnly) {
        e.preventDefault()
    }
}

// Records a primary press on a row; it becomes a drag only once it passes the threshold (see pendingRowPress)
function handleTablePointerDown (e: PointerEvent): void {
    pendingRowPress = null
    ignoreNextRowClick = false
    if (e.button !== PRIMARY_BUTTON || rowDrag != null) return
    const target = e.target as HTMLElement
    if (target.tagName === 'INPUT' && !(target as HTMLInputElement).readOnly) return
    const tr = target.closest('tr[data-var]')
    const name = tr?.getAttribute('data-var') ?? null
    if (name == null) return
    pendingRowPress = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        colName: target.closest('td[data-col]')?.getAttribute('data-col') ?? firstColName(),
        beginSelection: rowDragStarter(e, name)
    }
}

// Picks the drag form from the modifiers, matching the click forms: Ctrl adds, Shift ranges from the anchor
function rowDragStarter (e: PointerEvent, name: string): () => void {
    const add = e.ctrlKey || e.metaKey
    if (add && e.shiftKey) return () => selection.beginDragAddingExtending()
    if (e.shiftKey) return () => selection.beginDragExtending()
    if (add) return () => selection.beginDragAddingFrom(name)
    return () => selection.beginDragFrom(name)
}

function handlePendingRowPressMove (e: PointerEvent): void {
    const press = pendingRowPress
    if (press == null || e.pointerId !== press.pointerId) return
    // The release was lost or another button joined in; either way this press is no longer a drag
    if (e.buttons !== PRIMARY_BUTTON_ONLY) {
        pendingRowPress = null
        return
    }
    if (Math.hypot(e.clientX - press.startX, e.clientY - press.startY) <= DRAG_THRESHOLD_PX) return
    startRowDrag(press, e.currentTarget as HTMLElement, e.clientX, e.clientY)
}

function cancelPendingRowPress (): void {
    pendingRowPress = null
}

function startRowDrag (press: PendingRowPress, tableWrap: HTMLElement, clientX: number, clientY: number): void {
    pendingRowPress = null
    // A drag sends no click to another row, so commit an edit in progress here, as that click would have
    const active = document.activeElement as HTMLInputElement | null
    if (active != null && active.tagName === 'INPUT' && !active.readOnly) active.blur()
    press.beginSelection()
    rowDrag = {
        session: new PointerDragSession(tableWrap, press.pointerId, {
            onMove: handleRowDragMove,
            onEnd: handleRowDragEnd
        }),
        colName: press.colName,
        lastName: null
    }
    // Rows only scroll vertically; a sideways scroll would move no row under the pointer
    rowDragScroller?.start('rows', clientX, clientY)
    extendRowDragTo(clientX, clientY)
}

function handleRowDragMove (clientX: number, clientY: number): void {
    rowDragScroller?.updatePointer(clientX, clientY)
    extendRowDragTo(clientX, clientY)
}

// Most moves stay on the row already under the pointer, so those return before any selection work
function extendRowDragTo (clientX: number, clientY: number): void {
    const drag = rowDrag
    if (drag == null) return
    const tr = rowAtClientY(clientY)
    const name = tr?.getAttribute('data-var') ?? null
    if (name == null || name === drag.lastName) return
    drag.lastName = name
    selection.dragTo(displayOrder(), name)
    renderSelection()
}

// Hit-tests by height alone and clamps to the first and last row, so the pointer over the sticky
// header, beside the table or outside the webview still selects the nearest row. Binary search,
// because the display limit can put thousands of rows in the table.
function rowAtClientY (clientY: number): HTMLElement | null {
    const rowElements = Array.from(document.querySelectorAll<HTMLElement>('.wsb-table tbody tr[data-var]'))
    if (rowElements.length === 0) return null
    let low = 0
    let high = rowElements.length - 1
    while (low < high) {
        const mid = Math.ceil((low + high) / 2)
        if (rowElements[mid].getBoundingClientRect().top <= clientY) {
            low = mid
        } else {
            high = mid - 1
        }
    }
    return rowElements[low]
}

// The drag is announced once, on release, not on every move. The caret moves to the row the drag
// ended on, so Shift+arrow continues from there
function handleRowDragEnd (): void {
    const drag = rowDrag
    rowDrag = null
    rowDragScroller?.stop()
    selection.endDrag()
    ignoreNextRowClick = true
    if (drag == null) return
    const tr = drag.lastName == null ? null : document.querySelector(`.wsb-table tbody tr[data-var="${CSS.escape(drag.lastName)}"]`)
    if (tr != null) focusCellAfterClick(tr, drag.colName)
    announceSelection()
}

function handleTableDblClick (e: MouseEvent): void {
    const target = e.target as HTMLElement
    if (target.tagName === 'INPUT') return
    const tr = target.closest('tr[data-var]')
    if (tr != null) {
        const varName = tr.getAttribute('data-var')
        if (varName != null) {
            vscodeApi.postMessage({ type: 'openVariable', variable: varName })
        }
    }
}

// Delegated click handler for the table element
function handleTableClick (e: MouseEvent): void {
    const target = e.target as HTMLElement

    // Header click: toggle sort (skip if a resize is in progress — see startColumnResize)
    const th = target.closest('th')
    if (th != null) {
        if (resizing) return
        const colName = th.getAttribute('data-col')
        if (colName == null) return
        const col = columns.find((c: WorkspaceColumn) => c.name === colName)
        if (col == null || !col.sortable) return

        // Toggle direction if same column, otherwise start ascending
        if (sortColumn === colName) {
            sortDirection = sortDirection === 'asc' ? 'desc' : 'asc'
        } else {
            sortColumn = colName
            sortDirection = 'asc'
        }
        updateSortIndicators()
        notifyStateChanged()
        announce(`Sorted by ${col.label}, ${sortDirection === 'asc' ? 'ascending' : 'descending'}`)
        return
    }

    // Row click: update the selection (plain, Ctrl, Shift or Ctrl+Shift click), then focus the clicked cell
    const tr = target.closest('tr[data-var]')
    if (tr == null) return
    if (ignoreNextRowClick) {
        ignoreNextRowClick = false
        return
    }
    const varName = tr.getAttribute('data-var')
    if (varName == null) return
    const td = target.closest('td[data-col]')
    const colName = td?.getAttribute('data-col') ?? firstColName()
    const toggle = e.ctrlKey || e.metaKey
    if (e.shiftKey && toggle) {
        selection.addRange(displayOrder(), varName)
    } else if (e.shiftKey) {
        selection.selectRange(displayOrder(), varName)
    } else if (toggle) {
        selection.toggle(varName)
    } else {
        selection.selectOnly(varName)
    }
    renderSelection()
    // Mousedown prevented the native focus, so focus the cell here, as keyboard navigation does. Never the
    // readonly input: Chromium restores an input's last text selection when code focuses it, so an input
    // left select-all by an earlier edit would show highlighted. An input in edit mode keeps its focus
    if (e.shiftKey || toggle) {
        focusCellAfterClick(tr, colName)
        announceSelection()
    } else if (target.tagName !== 'INPUT' || (target as HTMLInputElement).readOnly) {
        focusCellAfterClick(tr, colName)
    }
}

// Focus events fire during focus(), so the flag covers exactly this one focus move
function focusCellAfterClick (tr: Element, colName: string): void {
    focusingFromClick = true
    try {
        focusCell(tr, colName)
    } finally {
        focusingFromClick = false
    }
}

// Right-click inside the selection keeps it, so the menu acts on all of it; outside, it selects only that row first.
// This runs before VS Code reads data-vscode-context for the menu, so the menu sees the new selection.
function handleTableContextMenu (e: MouseEvent): void {
    const tr = (e.target as HTMLElement).closest('tr[data-var]')
    if (tr == null) return
    const varName = tr.getAttribute('data-var')
    if (varName == null || selection.has(varName)) return
    selection.selectOnly(varName)
    renderSelection()
}

// Manages focus-related CSS classes and syncs row selection when a cell receives focus
function handleFocusIn (e: FocusEvent): void {
    const target = e.target as HTMLElement
    const tr = target.closest('tr[data-var]')
    if (tr != null) {
        tr.classList.add('wsb-row-focused')
        tr.classList.remove('wsb-row-selected-unfocused')
        const varName = tr.getAttribute('data-var')
        if (varName == null) return
        activeVarName = varName
        // Keeps the single-row behavior (entering the grid selects the row you land on) without
        // re-selecting a row that a Ctrl+click inside the grid just deselected
        const from = (e.relatedTarget as HTMLElement | null)?.closest('tr[data-var]') ?? null
        if (!focusingFromClick && selection.isEmpty() && from == null) {
            selection.selectOnly(varName)
            renderSelection()
        }
    }
}

function handleFocusOut (e: FocusEvent): void {
    const target = e.target as HTMLElement
    // A click focuses the cell, not its readonly input, so the input's blur can't clear the click-to-edit
    // timestamp; leaving the cell does. Moving into the cell's own input (entering edit mode) keeps it
    const td = target.closest('td[data-col]')
    const next = e.relatedTarget as Node | null
    if (td != null && (next == null || !td.contains(next))) {
        td.querySelectorAll<HTMLInputElement>('input').forEach((input: HTMLInputElement) => { delete input.dataset.editReady })
    }
    const tr = target.closest('tr[data-var]')
    if (tr != null) {
        tr.classList.remove('wsb-row-focused')
        if (tr.classList.contains('wsb-selected')) {
            tr.classList.add('wsb-row-selected-unfocused')
        }
    }
}

// Dispatches keyboard shortcuts via the KEY_BINDINGS table
function handleDocumentKeydown (e: KeyboardEvent): void {
    if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey) {
        const active = document.activeElement as HTMLElement | null
        const inTbody = active?.closest('tbody') != null
        const inThead = active?.closest('thead') != null
        const inStatusBar = active?.closest('.wsb-status-bar') != null

        const focusTbody = (): void => {
            const tbody = document.querySelector<HTMLElement>('.wsb-table tbody')
            // Same sticky-header shift as the window focus redirect; the focus listener handles scrolling
            tbody?.focus({ preventScroll: true })
        }
        const focusHeader = (): void => {
            const targetCol = defaultColName()
            const th = document.querySelector<HTMLElement>(`.wsb-table thead th[data-col="${CSS.escape(targetCol)}"]`)
            if (th != null) {
                focusedColName = targetCol
                th.focus()
            }
        }
        // The status bar can hold several links ("Change limit" and a select-all link); Tab and Shift+Tab walk them in order
        const statusLinks = Array.from(document.querySelectorAll<HTMLElement>('.wsb-status-bar:not([style*="display: none"]) .wsb-status-link'))
        const activeLinkIndex = active == null ? -1 : statusLinks.indexOf(active)
        const focusLinkOrFallback = (link: HTMLElement | undefined, fallback: () => void): void => {
            if (link != null) {
                link.focus()
            } else {
                fallback()
            }
        }

        if (e.shiftKey) {
            if (inTbody) {
                e.preventDefault()
                focusLinkOrFallback(statusLinks[statusLinks.length - 1], focusHeader)
            } else if (inStatusBar) {
                e.preventDefault()
                focusLinkOrFallback(activeLinkIndex > 0 ? statusLinks[activeLinkIndex - 1] : undefined, focusHeader)
            } else if (inThead) {
                e.preventDefault()
                focusTbody()
            }
        } else {
            if (inTbody) {
                e.preventDefault()
                focusHeader()
            } else if (inThead) {
                e.preventDefault()
                focusLinkOrFallback(statusLinks[0], focusTbody)
            } else if (inStatusBar) {
                e.preventDefault()
                focusLinkOrFallback(activeLinkIndex >= 0 ? statusLinks[activeLinkIndex + 1] : undefined, focusTbody)
            }
        }
        return
    }

    const ctrl = e.ctrlKey || e.metaKey
    const binding = KEY_BINDINGS.find(
        b => b.key === e.key &&
            (b.ctrlKey === true ? ctrl : !ctrl) &&
            (b.shiftKey === true ? e.shiftKey : !e.shiftKey) &&
            (b.guard == null || b.guard())
    )
    if (binding != null) {
        e.preventDefault()
        // VS Code forwards keydowns that reach the window to the workbench even when the default is
        // prevented, so a handled key must stop here: otherwise Ctrl+A also ran VS Code's Select All
        e.stopPropagation()
        binding.action()
    }
}

// #endregion

// #region Row Selection

// Applies the selection to every row (class and aria-selected for screen readers) and publishes it
// on <tbody> for the context menu, which VS Code merges with the clicked row's context
function renderSelection (): void {
    const tbody = document.querySelector<HTMLElement>('.wsb-table tbody')
    if (tbody == null) return
    for (const child of Array.from(tbody.children)) {
        const tr = child as HTMLElement
        const name = tr.dataset.var
        if (name == null) continue
        const selected = selection.has(name)
        tr.classList.toggle('wsb-selected', selected)
        tr.setAttribute('aria-selected', String(selected))
    }
    tbody.setAttribute('data-vscode-context', JSON.stringify(selectionContext()))
    renderStatusBar()
}

// VS Code merges this into every row's context, so `enablement: "!wsbMultiSelect"` greys out
// Rename and Edit Value, and Delete sees every selected name. Empty for one row, so the
// single-variable menu behaves exactly as before.
function selectionContext (): WorkspaceSelectionContext {
    const allVariables = selection.mode === 'allVariables'
    const names = selection.orderedNames(displayOrder())
    if (!allVariables && names.length <= 1) return {}
    const context: WorkspaceSelectionContext = { wsbMultiSelect: true, selectedVarNames: names }
    if (allVariables) context.wsbAllVariables = true
    return context
}

// #endregion

// #region Column Resizing

function startColumnResize (e: MouseEvent, th: HTMLTableCellElement, colName: string): void {
    e.preventDefault()
    e.stopPropagation()
    resizing = true

    const startX = e.clientX
    const startW = th.offsetWidth
    // Use the stylesheet-defined minimum
    const minWidth = colName === 'Name' ? 65 : 55

    const onMouseMove = (moveEvent: MouseEvent): void => {
        const delta = moveEvent.clientX - startX
        const newWidth = Math.max(minWidth, startW + delta)

        // Pin all three width properties so table-layout:fixed cannot redistribute space
        th.style.width = `${newWidth}px`
        th.style.minWidth = `${newWidth}px`
        th.style.maxWidth = `${newWidth}px`
        th.classList.add('wsb-manually-resized')

        // Mirror the triple-constraint on all data cells in this column
        const cells = document.querySelectorAll(`.wsb-table td[data-col="${CSS.escape(colName)}"]`)
        cells.forEach((cell: Element) => {
            const cellEl = cell as HTMLElement
            cellEl.style.width = `${newWidth}px`
            cellEl.style.minWidth = `${newWidth}px`
            cellEl.style.maxWidth = `${newWidth}px`
        })
    }

    const onMouseUp = (): void => {
        document.removeEventListener('mousemove', onMouseMove)
        document.removeEventListener('mouseup', onMouseUp)

        // Brief delay before clearing the resizing flag prevents
        // the sort click handler from firing during a resize
        setTimeout(() => { resizing = false }, 50)

        columnWidths[colName] = th.offsetWidth
        notifyStateChanged()
    }

    document.addEventListener('mousemove', onMouseMove)
    document.addEventListener('mouseup', onMouseUp)
}

// #endregion

// #region Helpers

// Finds the value input element for a given variable name
function findValueInput (varName: string): HTMLInputElement | null {
    return document.querySelector(`.wsb-table tbody tr[data-var="${CSS.escape(varName)}"] .wsb-value-input`)
}

// Finds the name input element for a given variable name
function findNameInput (varName: string): HTMLInputElement | null {
    return document.querySelector(`.wsb-table tbody tr[data-var="${CSS.escape(varName)}"] .wsb-name-input`)
}

// Posts the current UI state to the extension for persistence
function notifyStateChanged (): void {
    vscodeApi.postMessage({
        type: 'stateChanged',
        state: { columnWidths, sortColumn, sortDirection }
    })
}

// #endregion
