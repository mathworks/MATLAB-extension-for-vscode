// Copyright 2026 The MathWorks, Inc.

import { GridSelectionModel, GestureTarget } from './GridSelectionModel'
import { NavigationModel } from './NavigationModel'
import { MatlabCellCoord } from '../types'

/** The modifier keys of a key or mouse event, without the event object, so this module needs no DOM. */
export interface ModifierState {
    readonly shiftKey: boolean
    readonly ctrlKey: boolean
    readonly metaKey: boolean
}

/** What the webview must do with a key: block the browser default when handled, and scroll only when scrollTo is set. */
export type KeyResult =
    | { readonly handled: false }
    | { readonly handled: true, readonly scrollTo: MatlabCellCoord | null }

/** How a mouse press is treated. */
export type PressKind = 'primary' | 'secondary' | 'ignored'

/**
 * Which modifier keys mean what on a platform. Passed in as data so no method needs a platform flag.
 * On macOS, Cmd toggles and Ctrl+click is a right-click; elsewhere Ctrl toggles.
 */
export interface PlatformBindings {
    readonly toggleModifier: 'ctrlKey' | 'metaKey'
    readonly secondaryClickModifier: 'ctrlKey' | null
}

export const MAC_BINDINGS: PlatformBindings = { toggleModifier: 'metaKey', secondaryClickModifier: 'ctrlKey' }
export const WINDOWS_LINUX_BINDINGS: PlatformBindings = { toggleModifier: 'ctrlKey', secondaryClickModifier: null }

/**
 * Picks the bindings for the platform the webview runs on.
 * @param userAgent - navigator.userAgent, or '' where it isn't available.
 * @returns MAC_BINDINGS on Apple platforms, otherwise WINDOWS_LINUX_BINDINGS.
 */
export function bindingsForUserAgent (userAgent: string): PlatformBindings {
    return /Mac|iPhone|iPad/.test(userAgent) ? MAC_BINDINGS : WINDOWS_LINUX_BINDINGS
}

const PRIMARY_BUTTON = 0
const SECONDARY_BUTTON = 2

/**
 * Translates user input (keys, mouse buttons and modifiers) into GridSelectionModel calls.
 * It only chooses which model method to call; every selection rule lives in the model.
 */
export class SelectionInput {
    constructor (
        private readonly model: GridSelectionModel,
        private readonly navigation: NavigationModel,
        private readonly bindings: PlatformBindings
    ) {}

    /**
     * Decides whether a press selects, acts as a right-click, or is ignored (middle, back, forward).
     * @param button - MouseEvent.button.
     * @param mods - Modifier keys held during the press.
     * @returns The kind of press.
     */
    classifyPress (button: number, mods: ModifierState): PressKind {
        if (button === SECONDARY_BUTTON) return 'secondary'
        if (button !== PRIMARY_BUTTON) return 'ignored'
        const secondaryModifier = this.bindings.secondaryClickModifier
        if (secondaryModifier != null && mods[secondaryModifier]) return 'secondary'
        return 'primary'
    }

    /**
     * Starts a primary-button gesture, choosing the model's begin* method from the modifiers.
     * @param target - The pressed cell or header.
     * @param mods - Modifier keys held during the press.
     */
    pressPrimary (target: GestureTarget, mods: ModifierState): void {
        const toggle = mods[this.bindings.toggleModifier]
        if (toggle && mods.shiftKey) {
            this.model.beginToggleExtend(target)
        } else if (toggle) {
            this.model.beginToggle(target)
        } else if (mods.shiftKey) {
            this.model.beginExtend(target)
        } else {
            this.model.beginReplace(target)
        }
    }

    /**
     * Right-click: modifiers are ignored.
     * @param target - The pressed cell or header.
     */
    pressSecondary (target: GestureTarget): void {
        this.model.pressSecondary(target)
    }

    /** Corner click: select all. */
    pressCorner (): void {
        this.model.selectAllCells()
    }

    /**
     * Handles a selection key. Keys that aren't selection keys are left to the
     * browser and VS Code. After a handled key the active cell is scrolled into view.
     * @param key - KeyboardEvent.key.
     * @param mods - Modifier keys held.
     * @param dims - Grid size as [rows, cols].
     * @returns Whether the key was handled and which cell to scroll into view.
     */
    handleKey (key: string, mods: ModifierState, dims: [number, number]): KeyResult {
        const active = this.model.getActive()
        if (active == null) return { handled: false }

        const command = this.commandFor(key, mods, active, dims)
        if (command == null) return { handled: false }

        // A key must not change the anchor or base under a drag, and scrolling would fight auto-scroll
        if (this.model.isGestureActive()) return { handled: true, scrollTo: null }

        switch (command.kind) {
            case 'navigate':
                this.model.selectCell(command.target)
                break
            case 'extend':
                this.model.extendActiveTo(command.target)
                break
            case 'selectAll':
                this.model.selectAllCells()
                break
            case 'wholeRows':
                this.model.selectWholeRows()
                break
            case 'wholeColumns':
                this.model.selectWholeColumns()
                break
            case 'rotateAnchor':
                this.model.rotateAnchor()
                break
        }
        return { handled: true, scrollTo: this.model.getActive() }
    }

    /**
     * Maps a key and its modifiers to a selection command, or null if it isn't a selection key.
     * On the keyboard, Ctrl and Cmd both mean Ctrl: with arrows they mean "to the edge", not "keep
     * earlier ranges", so Ctrl+Shift+Arrow is a Shift extension like any other. Letters match in either
     * case so Caps Lock doesn't break shortcuts, and they need exactly Ctrl/Cmd, so Ctrl+Shift+A
     * stays free for VS Code.
     */
    private commandFor (key: string, mods: ModifierState, active: MatlabCellCoord, dims: [number, number]): KeyCommand | null {
        const ctrl = mods.ctrlKey || mods.metaKey
        const letter = key.length === 1 ? key.toLowerCase() : key

        if (letter === 'a' && ctrl && !mods.shiftKey) return { kind: 'selectAll' }
        if (key === ' ' && mods.shiftKey && !ctrl) return { kind: 'wholeRows' }
        if (key === ' ' && ctrl && !mods.shiftKey) return { kind: 'wholeColumns' }
        if (key === '.' && ctrl && !mods.shiftKey) return { kind: 'rotateAnchor' }

        const target = this.navigation.computeMove(key, active, dims, ctrl)
        if (target == null) return null
        return mods.shiftKey ? { kind: 'extend', target } : { kind: 'navigate', target }
    }
}

/** A keyboard selection action, decided before it is applied so a drag can swallow it unapplied. */
type KeyCommand =
    | { readonly kind: 'navigate', readonly target: MatlabCellCoord }
    | { readonly kind: 'extend', readonly target: MatlabCellCoord }
    | { readonly kind: 'selectAll' }
    | { readonly kind: 'wholeRows' }
    | { readonly kind: 'wholeColumns' }
    | { readonly kind: 'rotateAnchor' }
