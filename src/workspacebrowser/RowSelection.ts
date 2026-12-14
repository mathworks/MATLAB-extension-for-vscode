// Copyright 2026 The MathWorks, Inc.

// Row selection for the Workspace browser. Pure: no DOM and no vscode, so the webview
// bundle can import it and it can be unit tested on its own.
//
// The selection is a set of variable names, never row positions, so re-sorting or
// refreshing the data can't change which variables are selected.
// Every method that needs an order takes the current display order explicitly.

export type RowSelectionMode = 'shown' | 'allVariables'

export class RowSelection {
    private readonly names: Set<string> = new Set<string>()
    private anchorName: string | null = null
    private currentMode: RowSelectionMode = 'shown'
    // The rows selected before the current drag; empty outside a drag
    private dragBase: Set<string> = new Set<string>()

    get mode (): RowSelectionMode {
        return this.currentMode
    }

    get anchor (): string | null {
        return this.anchorName
    }

    selectOnly (name: string): void {
        this.leaveAllVariables()
        this.names.clear()
        this.names.add(name)
        this.anchorName = name
    }

    toggle (name: string): void {
        this.leaveAllVariables()
        if (this.names.has(name)) {
            this.names.delete(name)
        } else {
            this.names.add(name)
        }
        this.anchorName = name
    }

    // Replaces the selection with the rows between the anchor and `to`, keeping the anchor
    selectRange (order: readonly string[], to: string): void {
        this.leaveAllVariables()
        const range = this.rangeFromAnchor(order, to)
        this.names.clear()
        for (const name of range) this.names.add(name)
    }

    addRange (order: readonly string[], to: string): void {
        this.leaveAllVariables()
        for (const name of this.rangeFromAnchor(order, to)) this.names.add(name)
    }

    // A drag rebuilds the selection on every move from the rows selected before it plus the anchor-to-pointer
    // range, so moving back toward the anchor shrinks the range. These four start one, matching the click
    // forms: plain, Shift, Ctrl and Ctrl+Shift.

    beginDragFrom (name: string): void {
        this.startDrag(new Set<string>())
        this.anchorName = name
    }

    beginDragExtending (): void {
        this.startDrag(new Set<string>())
    }

    beginDragAddingFrom (name: string): void {
        this.startDrag(new Set<string>(this.names))
        this.anchorName = name
    }

    beginDragAddingExtending (): void {
        this.startDrag(new Set<string>(this.names))
    }

    dragTo (order: readonly string[], to: string): void {
        const range = this.rangeFromAnchor(order, to)
        this.names.clear()
        for (const name of this.dragBase) this.names.add(name)
        for (const name of range) this.names.add(name)
    }

    endDrag (): void {
        this.dragBase = new Set<string>()
    }

    selectAllShown (order: readonly string[]): void {
        this.leaveAllVariables()
        this.names.clear()
        for (const name of order) this.names.add(name)
        if (this.anchorName == null || !this.names.has(this.anchorName)) {
            this.anchorName = order[0] ?? null
        }
    }

    // Includes variables hidden by the display limit. The shown rows are also kept
    // in the set so that leaving the mode with Ctrl+click or Shift starts from what is visible.
    selectAllVariables (order: readonly string[]): void {
        this.selectAllShown(order)
        this.currentMode = 'allVariables'
    }

    clear (): void {
        this.currentMode = 'shown'
        this.names.clear()
        this.anchorName = null
    }

    rename (oldName: string, newName: string): void {
        if (this.names.delete(oldName)) this.names.add(newName)
        if (this.anchorName === oldName) this.anchorName = newName
    }

    // Drops names that are no longer shown. A vanished anchor moves to the first
    // remaining selected name so a later Shift range still has a sensible start.
    retain (order: readonly string[]): void {
        if (this.currentMode === 'allVariables') {
            this.selectAllVariables(order)
            return
        }
        const shown = new Set<string>(order)
        for (const name of Array.from(this.names)) {
            if (!shown.has(name)) this.names.delete(name)
        }
        if (this.anchorName != null && !shown.has(this.anchorName)) {
            this.anchorName = this.orderedNames(order)[0] ?? null
        }
    }

    has (name: string): boolean {
        return this.currentMode === 'allVariables' || this.names.has(name)
    }

    // In allVariables mode this counts only the shown rows; the caller knows the total
    countShown (order: readonly string[]): number {
        return this.currentMode === 'allVariables' ? order.length : this.names.size
    }

    isEmpty (): boolean {
        return this.currentMode === 'shown' && this.names.size === 0
    }

    // Selected names in display order, so copy and open go top to bottom whatever the click order
    orderedNames (order: readonly string[]): string[] {
        return order.filter((name: string) => this.has(name))
    }

    private startDrag (base: Set<string>): void {
        this.leaveAllVariables()
        this.dragBase = base
    }

    private leaveAllVariables (): void {
        this.currentMode = 'shown'
    }

    private rangeFromAnchor (order: readonly string[], to: string): string[] {
        const end = order.indexOf(to)
        if (end < 0) return []
        let start = this.anchorName == null ? -1 : order.indexOf(this.anchorName)
        if (start < 0) {
            start = end
            this.anchorName = to
        }
        const low = Math.min(start, end)
        const high = Math.max(start, end)
        return order.slice(low, high + 1)
    }
}
