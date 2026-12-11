// Copyright 2026 The MathWorks, Inc.

// Message contracts between the Live Script Preview webview and the extension host.

/**
 * How a link should be handled. Mirrors the `data-link-type` attribute the
 * renderer writes on every `<a>` it emits; see the renderer's `classifyLinkType`.
 */
export type LinkType = 'web' | 'anchor' | 'docs' | 'file' | 'matlab' | 'unknown'

/** The <style> element in the webview's page holding the document's styles, which each update replaces. */
export const DOCUMENT_STYLES_ID = 'document-styles'

/**
 * Data URIs keyed by a hash of their content. Rendered HTML carries the hash in
 * place of the URI, as `data-blob-src` or `data-blob-poster`, so an image is sent
 * to the webview once rather than with every update. A key always names the same
 * bytes, so a cached entry can be missing but never stale.
 */
export type Blobs = Record<string, string>

/** Messages the extension host sends to the webview. */
export type ExtToWebview =
    | { type: 'scrollTo', line: number }
    // A render has started; an `update` or `renderDone` follows.
    | { type: 'rendering' }
    // A render ended without an update, e.g. it failed.
    | { type: 'renderDone' }
    // New content for the document, with whichever of its blobs the webview
    // is not already known to hold.
    | { type: 'update', html: string, styles: string, blobs: Blobs }
    // Blobs the webview asked for with `needBlobs`.
    | { type: 'blobs', blobs: Blobs }

/** Messages the webview sends to the extension host. */
export type WebviewToExt =
    // The webview's script has started, with an empty blob cache: on first load,
    // and again whenever the webview reloads.
    | { type: 'ready' }
    // An update referenced blobs the webview does not hold.
    | { type: 'needBlobs', hashes: string[] }
    | { type: 'scrolled', line: number }
    | { type: 'openUrl', url: string }
    | { type: 'openFile', url: string }
    | { type: 'runMatlabCommand', command: string }
    | { type: 'openDoc', id: string }

/**
 * The slice of the MATLAB session the preview needs.
 *
 * Narrower than MVM on purpose: the preview only has to know whether a session
 * is available and how to hand it a command. Depending on the interface rather
 * than the class keeps the panel testable with a stub, and keeps the preview out
 * of the way of the rest of MVM's surface.
 */
export interface MatlabSession {
    /** True when a session is connected and able to accept a command. */
    isConnected: () => boolean

    /** Evaluate `command` in the connected session. */
    evaluate: (command: string) => void
}
