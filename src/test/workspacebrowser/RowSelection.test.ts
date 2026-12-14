// Copyright 2026 The MathWorks, Inc.

// Tests for the Workspace browser's row selection model. It is pure, so these drive it directly.

import { expect } from 'chai'
import { RowSelection } from '../../workspacebrowser/RowSelection'

const ORDER: string[] = ['a', 'b', 'c', 'd', 'e']

suite('RowSelection', () => {
    // A plain click replaces whatever was selected and becomes the anchor
    test('selectOnly replaces the selection and sets the anchor', () => {
        const selection = new RowSelection()
        selection.toggle('a')
        selection.selectOnly('c')
        expect(selection.orderedNames(ORDER)).to.deep.equal(['c'])
        expect(selection.anchor).to.equal('c')
    })

    // Ctrl+click and Ctrl+Space add and remove one row
    test('toggle adds and removes a row and moves the anchor', () => {
        const selection = new RowSelection()
        selection.selectOnly('a')
        selection.toggle('c')
        expect(selection.orderedNames(ORDER)).to.deep.equal(['a', 'c'])
        selection.toggle('a')
        expect(selection.orderedNames(ORDER)).to.deep.equal(['c'])
        expect(selection.anchor).to.equal('a')
    })

    // Shift ranges run from the anchor in display order, either direction, and replace
    test('selectRange selects from the anchor to the target in display order', () => {
        const selection = new RowSelection()
        selection.selectOnly('d')
        selection.selectRange(ORDER, 'b')
        expect(selection.orderedNames(ORDER)).to.deep.equal(['b', 'c', 'd'])
        selection.selectRange(ORDER, 'e')
        expect(selection.orderedNames(ORDER)).to.deep.equal(['d', 'e'])
        expect(selection.anchor).to.equal('d')
    })

    // Ctrl+Shift+click keeps the existing rows
    test('addRange adds the range to the existing selection', () => {
        const selection = new RowSelection()
        selection.selectOnly('a')
        selection.toggle('d')
        selection.addRange(ORDER, 'e')
        expect(selection.orderedNames(ORDER)).to.deep.equal(['a', 'd', 'e'])
    })

    // With no anchor yet, a Shift range starts at its own target rather than selecting nothing
    test('selectRange with no anchor selects only the target', () => {
        const selection = new RowSelection()
        selection.selectRange(ORDER, 'c')
        expect(selection.orderedNames(ORDER)).to.deep.equal(['c'])
        expect(selection.anchor).to.equal('c')
    })

    // The selection is names, so a new sort order changes the order but not the set
    test('a different display order keeps the same names selected', () => {
        const selection = new RowSelection()
        selection.selectOnly('b')
        selection.toggle('d')
        const sorted = ['e', 'd', 'c', 'b', 'a']
        selection.retain(sorted)
        expect(selection.orderedNames(sorted)).to.deep.equal(['d', 'b'])
    })

    // Vanished names drop out, the rest stay, and a vanished anchor moves to a remaining name
    test('retain drops vanished names and moves a vanished anchor', () => {
        const selection = new RowSelection()
        selection.selectOnly('b')
        selection.toggle('d')
        selection.toggle('e')
        selection.retain(['a', 'b', 'c', 'd'])
        expect(selection.orderedNames(['a', 'b', 'c', 'd'])).to.deep.equal(['b', 'd'])
        expect(selection.anchor).to.equal('b')
    })

    // A rename from the browser keeps the variable selected under its new name
    test('rename keeps the variable selected and the anchor on it', () => {
        const selection = new RowSelection()
        selection.selectOnly('b')
        selection.rename('b', 'bb')
        expect(selection.has('bb')).to.equal(true)
        expect(selection.has('b')).to.equal(false)
        expect(selection.anchor).to.equal('bb')
    })

    // Ctrl+A selects every shown row and keeps an anchor that is still shown
    test('selectAllShown selects every shown row', () => {
        const selection = new RowSelection()
        selection.selectOnly('c')
        selection.selectAllShown(ORDER)
        expect(selection.countShown(ORDER)).to.equal(5)
        expect(selection.anchor).to.equal('c')
        expect(selection.mode).to.equal('shown')
    })

    // "Select all variables" mode covers names hidden by the display limit, and any new selection action leaves it
    test('all-variables mode includes hidden names until the selection changes', () => {
        const selection = new RowSelection()
        selection.selectAllVariables(ORDER)
        expect(selection.mode).to.equal('allVariables')
        expect(selection.has('hidden')).to.equal(true)
        selection.toggle('a')
        expect(selection.mode).to.equal('shown')
        expect(selection.orderedNames(ORDER)).to.deep.equal(['b', 'c', 'd', 'e'])
    })

    // A refresh in all-variables mode keeps the mode and covers newly shown rows
    test('retain in all-variables mode keeps the mode', () => {
        const selection = new RowSelection()
        selection.selectAllVariables(ORDER)
        selection.retain(['a', 'z'])
        expect(selection.mode).to.equal('allVariables')
        expect(selection.orderedNames(['a', 'z'])).to.deep.equal(['a', 'z'])
    })

    test('clear empties the selection and leaves all-variables mode', () => {
        const selection = new RowSelection()
        selection.selectAllVariables(ORDER)
        selection.clear()
        expect(selection.isEmpty()).to.equal(true)
        expect(selection.mode).to.equal('shown')
        expect(selection.anchor).to.equal(null)
    })

    // A plain drag replaces the selection with the range from the pressed row, and the range follows the
    // pointer back past the anchor rather than only growing
    test('a plain drag selects from the pressed row and follows the pointer both ways', () => {
        const selection = new RowSelection()
        selection.selectOnly('a')
        selection.beginDragFrom('c')
        selection.dragTo(ORDER, 'e')
        expect(selection.orderedNames(ORDER)).to.deep.equal(['c', 'd', 'e'])
        selection.dragTo(ORDER, 'b')
        expect(selection.orderedNames(ORDER)).to.deep.equal(['b', 'c'])
        expect(selection.anchor).to.equal('c')
    })

    // Shift+drag keeps the anchor from the earlier click, as Shift+click does
    test('a Shift drag ranges from the existing anchor', () => {
        const selection = new RowSelection()
        selection.selectOnly('b')
        selection.beginDragExtending()
        selection.dragTo(ORDER, 'd')
        expect(selection.orderedNames(ORDER)).to.deep.equal(['b', 'c', 'd'])
        expect(selection.anchor).to.equal('b')
    })

    // Ctrl+drag adds a range to what was selected; shrinking the range must not drop the earlier rows
    test('a Ctrl drag adds a range and shrinking it keeps the earlier selection', () => {
        const selection = new RowSelection()
        selection.selectOnly('e')
        selection.beginDragAddingFrom('a')
        selection.dragTo(ORDER, 'c')
        expect(selection.orderedNames(ORDER)).to.deep.equal(['a', 'b', 'c', 'e'])
        selection.dragTo(ORDER, 'a')
        expect(selection.orderedNames(ORDER)).to.deep.equal(['a', 'e'])
    })

    // Ctrl+Shift+drag adds the range from the existing anchor, as Ctrl+Shift+click does
    test('a Ctrl+Shift drag adds a range from the existing anchor', () => {
        const selection = new RowSelection()
        selection.selectOnly('a')
        selection.toggle('d')
        selection.beginDragAddingExtending()
        selection.dragTo(ORDER, 'e')
        expect(selection.orderedNames(ORDER)).to.deep.equal(['a', 'd', 'e'])
    })

    // A drag is a selection change, so it leaves all-variables mode like a click does
    test('a drag leaves all-variables mode', () => {
        const selection = new RowSelection()
        selection.selectAllVariables(ORDER)
        selection.beginDragFrom('b')
        selection.dragTo(ORDER, 'c')
        expect(selection.mode).to.equal('shown')
        expect(selection.orderedNames(ORDER)).to.deep.equal(['b', 'c'])
    })

    // After the drag ends, the next Ctrl drag must start from the drag's result, not the older snapshot
    test('endDrag makes the drag result the base of the next drag', () => {
        const selection = new RowSelection()
        selection.beginDragFrom('a')
        selection.dragTo(ORDER, 'b')
        selection.endDrag()
        selection.beginDragAddingFrom('d')
        selection.dragTo(ORDER, 'e')
        expect(selection.orderedNames(ORDER)).to.deep.equal(['a', 'b', 'd', 'e'])
    })
})
