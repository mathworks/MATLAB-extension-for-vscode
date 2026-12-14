// Copyright 2026 The MathWorks, Inc.

// Unit tests for SelectionInput, which only maps keys, buttons and modifiers to GridSelectionModel calls.
// The model's own rules are tested in GridSelectionModel.test.ts; here sinon spies check which model
// method is called, and each key's KeyResult is tested as a case array.

import { expect } from 'chai'
import * as sinon from 'sinon'
import { GridSelectionModel, GestureTarget } from '../../variableviewer/grid/GridSelectionModel'
import { NavigationModel } from '../../variableviewer/grid/NavigationModel'
import {
    SelectionInput, ModifierState, KeyResult, PressKind, PlatformBindings,
    MAC_BINDINGS, WINDOWS_LINUX_BINDINGS, bindingsForUserAgent
} from '../../variableviewer/grid/SelectionInput'

const NONE: ModifierState = { shiftKey: false, ctrlKey: false, metaKey: false }
const SHIFT: ModifierState = { shiftKey: true, ctrlKey: false, metaKey: false }
const CTRL: ModifierState = { shiftKey: false, ctrlKey: true, metaKey: false }
const META: ModifierState = { shiftKey: false, ctrlKey: false, metaKey: true }
const CTRL_SHIFT: ModifierState = { shiftKey: true, ctrlKey: true, metaKey: false }
const META_SHIFT: ModifierState = { shiftKey: true, ctrlKey: false, metaKey: true }

const CELL: GestureTarget = { kind: 'cell', row: 2, col: 3 }

type BeginMethod = 'beginReplace' | 'beginExtend' | 'beginToggle' | 'beginToggleExtend'

/** A 10x10 model with (1,1) active and selected, as after the grid is built. */
function builtModel (): GridSelectionModel {
    const model = new GridSelectionModel()
    model.setDimensions(10, 10)
    model.resetToFirstCell()
    return model
}

function inputFor (model: GridSelectionModel, bindings: PlatformBindings): SelectionInput {
    return new SelectionInput(model, new NavigationModel(), bindings)
}

suite('SelectionInput', () => {
    teardown(() => {
        sinon.restore()
    })

    // Modifier mapping: Shift extends, the platform's toggle key toggles, both together add-extend
    const pressCases: ReadonlyArray<{ readonly name: string, readonly bindings: PlatformBindings, readonly mods: ModifierState, readonly expected: BeginMethod }> = [
        { name: 'no modifier starts a replace gesture', bindings: WINDOWS_LINUX_BINDINGS, mods: NONE, expected: 'beginReplace' },
        { name: 'Shift starts an extend gesture', bindings: WINDOWS_LINUX_BINDINGS, mods: SHIFT, expected: 'beginExtend' },
        { name: 'Ctrl toggles on Windows and Linux', bindings: WINDOWS_LINUX_BINDINGS, mods: CTRL, expected: 'beginToggle' },
        { name: 'Ctrl+Shift add-extends on Windows and Linux', bindings: WINDOWS_LINUX_BINDINGS, mods: CTRL_SHIFT, expected: 'beginToggleExtend' },
        { name: 'Cmd toggles on macOS', bindings: MAC_BINDINGS, mods: META, expected: 'beginToggle' },
        { name: 'Cmd+Shift add-extends on macOS', bindings: MAC_BINDINGS, mods: META_SHIFT, expected: 'beginToggleExtend' },
        { name: 'the Windows key is not a toggle on Windows, so Win+click is a plain click', bindings: WINDOWS_LINUX_BINDINGS, mods: META, expected: 'beginReplace' }
    ]

    for (const c of pressCases) {
        test(`pressPrimary: ${c.name}`, () => {
            // Setup
            const model = builtModel()
            const spies = {
                beginReplace: sinon.spy(model, 'beginReplace'),
                beginExtend: sinon.spy(model, 'beginExtend'),
                beginToggle: sinon.spy(model, 'beginToggle'),
                beginToggleExtend: sinon.spy(model, 'beginToggleExtend')
            }

            // Exercise
            inputFor(model, c.bindings).pressPrimary(CELL, c.mods)

            // Verify
            const called = (Object.keys(spies) as BeginMethod[]).filter(name => spies[name].called)
            expect(called).to.deep.equal([c.expected])
            expect(spies[c.expected].calledOnceWithExactly(CELL)).to.equal(true)
        })
    }

    // Press classification: which presses select, which act as a right-click, which are ignored
    const classifyCases: ReadonlyArray<{ readonly name: string, readonly bindings: PlatformBindings, readonly button: number, readonly mods: ModifierState, readonly expected: PressKind }> = [
        { name: 'button 0 is primary', bindings: WINDOWS_LINUX_BINDINGS, button: 0, mods: NONE, expected: 'primary' },
        { name: 'button 0 with Ctrl is still primary on Windows (a toggle)', bindings: WINDOWS_LINUX_BINDINGS, button: 0, mods: CTRL, expected: 'primary' },
        { name: 'button 2 is secondary', bindings: WINDOWS_LINUX_BINDINGS, button: 2, mods: NONE, expected: 'secondary' },
        { name: 'Ctrl+click on macOS is a right-click, never a toggle', bindings: MAC_BINDINGS, button: 0, mods: CTRL, expected: 'secondary' },
        { name: 'Cmd+click on macOS is primary (a toggle)', bindings: MAC_BINDINGS, button: 0, mods: META, expected: 'primary' },
        { name: 'the middle button is ignored', bindings: WINDOWS_LINUX_BINDINGS, button: 1, mods: NONE, expected: 'ignored' },
        { name: 'the back button is ignored', bindings: WINDOWS_LINUX_BINDINGS, button: 3, mods: NONE, expected: 'ignored' },
        { name: 'the forward button is ignored', bindings: MAC_BINDINGS, button: 4, mods: NONE, expected: 'ignored' }
    ]

    for (const c of classifyCases) {
        test(`classifyPress: ${c.name}`, () => {
            // Setup
            const input = inputFor(builtModel(), c.bindings)

            // Exercise
            const kind = input.classifyPress(c.button, c.mods)

            // Verify
            expect(kind).to.equal(c.expected)
        })
    }

    test('pressSecondary forwards to the model with no modifiers involved', () => {
        // Setup
        const model = builtModel()
        const spy = sinon.spy(model, 'pressSecondary')

        // Exercise
        inputFor(model, WINDOWS_LINUX_BINDINGS).pressSecondary(CELL)

        // Verify
        expect(spy.calledOnceWithExactly(CELL)).to.equal(true)
    })

    test('pressCorner selects all cells', () => {
        // Setup
        const model = builtModel()

        // Exercise
        inputFor(model, WINDOWS_LINUX_BINDINGS).pressCorner()

        // Verify
        expect(model.getRows().isAll()).to.equal(true)
        expect(model.getCols().isAll()).to.equal(true)
    })

    // KeyResult: blocking the browser default and scrolling are separate decisions
    const keyCases: ReadonlyArray<{ readonly name: string, readonly start: { row: number, col: number }, readonly key: string, readonly mods: ModifierState, readonly expected: KeyResult }> = [
        { name: 'ArrowDown moves and asks to scroll the new active cell into view', start: { row: 3, col: 3 }, key: 'ArrowDown', mods: NONE, expected: { handled: true, scrollTo: { row: 4, col: 3 } } },
        { name: 'a navigation key at the edge is still handled and keeps the active cell in view', start: { row: 1, col: 1 }, key: 'ArrowUp', mods: NONE, expected: { handled: true, scrollTo: { row: 1, col: 1 } } },
        { name: 'Ctrl+End jumps to the last cell', start: { row: 3, col: 3 }, key: 'End', mods: CTRL, expected: { handled: true, scrollTo: { row: 10, col: 10 } } },
        { name: 'Cmd counts as Ctrl on the keyboard, as today', start: { row: 3, col: 3 }, key: 'ArrowRight', mods: META, expected: { handled: true, scrollTo: { row: 3, col: 10 } } },
        { name: 'Enter is not a selection key, so the browser and VS Code handle it', start: { row: 3, col: 3 }, key: 'Enter', mods: NONE, expected: { handled: false } },
        { name: 'Esc is not handled in Phase 1', start: { row: 3, col: 3 }, key: 'Escape', mods: NONE, expected: { handled: false } },
        { name: 'letters are not handled', start: { row: 3, col: 3 }, key: 'x', mods: NONE, expected: { handled: false } }
    ]

    for (const c of keyCases) {
        test(`handleKey: ${c.name}`, () => {
            // Setup
            const model = builtModel()
            model.selectCell(c.start)

            // Exercise
            const result = inputFor(model, WINDOWS_LINUX_BINDINGS).handleKey(c.key, c.mods, [10, 10])

            // Verify
            expect(result).to.deep.equal(c.expected)
        })
    }

    test('handleKey: a plain arrow selects only the target cell', () => {
        // Setup
        const model = builtModel()
        model.extendActiveTo({ row: 3, col: 3 })

        // Exercise
        inputFor(model, WINDOWS_LINUX_BINDINGS).handleKey('ArrowRight', NONE, [10, 10])

        // Verify
        expect(model.getRows().getIntervals()).to.deep.equal([{ start: 3, end: 3 }])
        expect(model.getCols().getIntervals()).to.deep.equal([{ start: 4, end: 4 }])
    })

    // Which model method each selection key calls. The model's own rules are tested
    // in GridSelectionModel.test.ts, so a spy per method is enough here
    type KeyMethod = 'selectCell' | 'extendActiveTo' | 'selectAllCells' | 'selectWholeRows' | 'selectWholeColumns' | 'rotateAnchor'
    const keyMappingCases: ReadonlyArray<{ readonly name: string, readonly key: string, readonly mods: ModifierState, readonly expected: KeyMethod }> = [
        { name: 'a plain arrow navigates', key: 'ArrowDown', mods: NONE, expected: 'selectCell' },
        { name: 'Shift+Arrow extends', key: 'ArrowDown', mods: SHIFT, expected: 'extendActiveTo' },
        { name: 'Ctrl+Shift+Arrow extends to the edge: Ctrl means "to the edge", not "keep ranges"', key: 'ArrowRight', mods: CTRL_SHIFT, expected: 'extendActiveTo' },
        { name: 'Shift+Home extends', key: 'Home', mods: SHIFT, expected: 'extendActiveTo' },
        { name: 'Shift+PageDown extends', key: 'PageDown', mods: SHIFT, expected: 'extendActiveTo' },
        { name: 'Ctrl+A selects all', key: 'a', mods: CTRL, expected: 'selectAllCells' },
        { name: 'Cmd+A selects all', key: 'a', mods: META, expected: 'selectAllCells' },
        { name: 'Ctrl+A with Caps Lock on (key "A") still selects all', key: 'A', mods: CTRL, expected: 'selectAllCells' },
        { name: 'Shift+Space selects whole rows', key: ' ', mods: SHIFT, expected: 'selectWholeRows' },
        { name: 'Ctrl+Space selects whole columns', key: ' ', mods: CTRL, expected: 'selectWholeColumns' },
        { name: 'Ctrl+. rotates the anchor', key: '.', mods: CTRL, expected: 'rotateAnchor' },
        { name: 'Cmd+. rotates the anchor, as Cmd counts as Ctrl', key: '.', mods: META, expected: 'rotateAnchor' }
    ]

    for (const c of keyMappingCases) {
        test(`handleKey: ${c.name}`, () => {
            // Setup
            const model = builtModel()
            model.selectCell({ row: 3, col: 3 })
            const methods: KeyMethod[] = ['selectCell', 'extendActiveTo', 'selectAllCells', 'selectWholeRows', 'selectWholeColumns', 'rotateAnchor']
            const spies = methods.map(name => sinon.spy(model, name))

            // Exercise
            const result = inputFor(model, WINDOWS_LINUX_BINDINGS).handleKey(c.key, c.mods, [10, 10])

            // Verify
            expect(methods.filter((_, i) => spies[i].called)).to.deep.equal([c.expected])
            expect(result).to.deep.equal({ handled: true, scrollTo: model.getActive() })
        })
    }

    // Keys that look close to a shortcut but aren't one must reach the browser and VS Code untouched
    const notSelectionKeys: ReadonlyArray<{ readonly name: string, readonly key: string, readonly mods: ModifierState }> = [
        { name: 'Ctrl+Shift+A is left to VS Code', key: 'A', mods: CTRL_SHIFT },
        { name: 'a bare letter A', key: 'a', mods: NONE },
        { name: 'a bare Space', key: ' ', mods: NONE },
        { name: 'Ctrl+Shift+Space', key: ' ', mods: CTRL_SHIFT },
        { name: 'Ctrl+Shift+.', key: '.', mods: CTRL_SHIFT },
        { name: 'a bare full stop', key: '.', mods: NONE },
        { name: 'F6 (move focus out of the grid)', key: 'F6', mods: NONE },
        { name: 'Tab (handled by the webview, not here)', key: 'Tab', mods: NONE }
    ]

    for (const c of notSelectionKeys) {
        test(`handleKey: ${c.name} is not handled`, () => {
            // Setup
            const model = builtModel()
            const versionBefore = model.getVersion()

            // Exercise
            const result = inputFor(model, WINDOWS_LINUX_BINDINGS).handleKey(c.key, c.mods, [10, 10])

            // Verify
            expect(result).to.deep.equal({ handled: false })
            expect(model.getVersion()).to.equal(versionBefore)
        })
    }

    test('handleKey: Shift+Arrow grows the selection from the anchor', () => {
        // Setup
        const model = builtModel()

        // Exercise
        const input = inputFor(model, WINDOWS_LINUX_BINDINGS)
        input.handleKey('ArrowDown', SHIFT, [10, 10])
        const result = input.handleKey('ArrowRight', SHIFT, [10, 10])

        // Verify
        expect(result).to.deep.equal({ handled: true, scrollTo: { row: 2, col: 2 } })
        expect(model.getSelectedSize()).to.deep.equal([2, 2])
        expect(model.getAnchor()).to.deep.equal({ row: 1, col: 1 })
    })

    test('handleKey: Ctrl+A during a drag is swallowed and changes nothing', () => {
        // Setup
        const model = builtModel()
        model.beginReplace(CELL)
        const versionBefore = model.getVersion()

        // Exercise
        const result = inputFor(model, WINDOWS_LINUX_BINDINGS).handleKey('a', CTRL, [10, 10])

        // Verify
        expect(result).to.deep.equal({ handled: true, scrollTo: null })
        expect(model.getVersion()).to.equal(versionBefore)
    })

    // A key must not change the anchor or the drag's starting selection under a drag, and scrolling
    // would fight auto-scroll
    test('handleKey: a selection key during a drag is swallowed without scrolling and changes nothing', () => {
        // Setup
        const model = builtModel()
        model.beginReplace(CELL)
        const versionBefore = model.getVersion()

        // Exercise
        const result = inputFor(model, WINDOWS_LINUX_BINDINGS).handleKey('ArrowDown', NONE, [10, 10])

        // Verify
        expect(result).to.deep.equal({ handled: true, scrollTo: null })
        expect(model.getVersion()).to.equal(versionBefore)
        expect(model.getActive()).to.deep.equal({ row: 2, col: 3 })
    })

    test('handleKey: a key that is not a selection key still reaches the browser during a drag', () => {
        // Setup
        const model = builtModel()
        model.beginReplace(CELL)

        // Exercise
        const result = inputFor(model, WINDOWS_LINUX_BINDINGS).handleKey('Enter', NONE, [10, 10])

        // Verify
        expect(result).to.deep.equal({ handled: false })
    })

    test('handleKey: nothing is handled for an empty variable, which has no active cell', () => {
        // Setup
        const model = new GridSelectionModel()
        model.setDimensions(0, 3)

        // Exercise
        const result = inputFor(model, WINDOWS_LINUX_BINDINGS).handleKey('ArrowDown', NONE, [0, 3])

        // Verify
        expect(result).to.deep.equal({ handled: false })
    })

    // Platform detection feeds the bindings once, so no method needs a platform flag
    test('bindingsForUserAgent picks the macOS bindings on Apple platforms and the others elsewhere', () => {
        // Exercise
        const mac = bindingsForUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Code/1.95.0')
        const windows = bindingsForUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Code/1.95.0')
        const linux = bindingsForUserAgent('Mozilla/5.0 (X11; Linux x86_64) Code/1.95.0')
        const unknown = bindingsForUserAgent('')

        // Verify
        expect(mac).to.equal(MAC_BINDINGS)
        expect(windows).to.equal(WINDOWS_LINUX_BINDINGS)
        expect(linux).to.equal(WINDOWS_LINUX_BINDINGS)
        expect(unknown).to.equal(WINDOWS_LINUX_BINDINGS)
    })
})
