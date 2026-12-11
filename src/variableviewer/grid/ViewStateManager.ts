// Copyright 2026 The MathWorks, Inc.

import { GridViewState, RestoredGridViewState, VariableMetadata, VVWebviewToExt } from '../types'
import { ColumnLayout } from './ColumnLayout'
import { GridSelectionModel } from './GridSelectionModel'

interface VsCodeApi {
    postMessage: (msg: VVWebviewToExt) => void
    getState: () => GridViewState | null
    setState: (state: GridViewState | null) => void
}

const SAVE_DEBOUNCE_MS: number = 300

/**
 * Manages persistence of the grid view state across webview hide/show cycles
 * using the VS Code webview state API.
 */
export class ViewStateManager {
    private debounceTimer: ReturnType<typeof setTimeout> | undefined

    constructor (
        private readonly api: VsCodeApi,
        private readonly selectionModel: GridSelectionModel,
        private readonly columnLayout: ColumnLayout,
        private readonly scrollContainer: HTMLElement
    ) {}

    /**
     * Persists the current grid state (scroll position, selection, column widths, data class) to the webview state store.
     * @param metadata - The current variable metadata, used to tag the saved state with the data class.
     */
    save (metadata: VariableMetadata): void {
        // The whole selection, with its anchor and active cell, so hiding the panel loses nothing
        const hasActive = this.selectionModel.getActive() != null
        const state: GridViewState = {
            matlabClass: metadata.dataType,
            viewport: {
                scroll: {
                    scrollTop: this.scrollContainer.scrollTop,
                    scrollLeft: this.scrollContainer.scrollLeft
                },
                selection: hasActive ? this.selectionModel.toState() : null
            },
            columnWidths: this.columnLayout.getAdjustments()
        }
        this.api.setState(state)
    }

    /**
     * Retrieves saved state if it belongs to a variable of the same class. A class change discards
     * everything, because the saved cells would show different data. A selection that no longer fits the
     * current size is not discarded here: it is clipped when GridSelectionModel.applyState applies it, so
     * the scroll position also comes back.
     * @param metadata - The current variable metadata to validate against.
     * @returns The saved viewport and column widths, or null if nothing applies.
     */
    restore (metadata: VariableMetadata): RestoredGridViewState | null {
        const saved = this.api.getState()
        if (saved == null) return null

        if (saved.matlabClass !== metadata.dataType) {
            this.clear()
            return null
        }

        return {
            viewport: saved.viewport,
            columnWidths: saved.columnWidths
        }
    }

    /** Clears any persisted state from the webview state store. */
    clear (): void {
        this.api.setState(null)
    }

    /**
     * Schedules a debounced save to collapse rapid scroll, selection, and resize events into a single write.
     * @param metadata - The current variable metadata.
     */
    scheduleSave (metadata: VariableMetadata): void {
        if (this.debounceTimer != null) {
            clearTimeout(this.debounceTimer)
        }
        this.debounceTimer = setTimeout(() => {
            this.debounceTimer = undefined
            this.save(metadata)
        }, SAVE_DEBOUNCE_MS)
    }

    /** Cancels any pending debounced save. */
    dispose (): void {
        if (this.debounceTimer != null) {
            clearTimeout(this.debounceTimer)
            this.debounceTimer = undefined
        }
    }
}
