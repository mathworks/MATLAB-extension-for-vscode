// Copyright 2026 The MathWorks, Inc.

// All Live Script Preview webview logic in one module with exported functions for
// testability. No classes — plain functions that operate on the DOM.

import { Blobs, DOCUMENT_STYLES_ID, ExtToWebview, WebviewToExt, LinkType } from './types'
import * as l10n from '@vscode/l10n'
import { RENDERING_INDICATOR_CLASS, renderingIndicatorHtml } from './renderingIndicator'

// VsCodeApi is injected via init() — tests pass a mock, production uses acquireVsCodeApi()
interface VsCodeApi { postMessage: (msg: WebviewToExt) => void }

// ── Module-Level State ───────────────────────────────────────────

let vscodeApi: VsCodeApi

// Set while we scroll the document ourselves, so the scroll listener does not
// report our own movement back to the editor as if the user had scrolled. It
// stays set until the scroll reaches its target: a smooth scroll runs for a few
// hundred milliseconds, and reporting a position partway through it pulls the
// editor back up behind where it was scrolled to.
let programmaticScroll = false
let programmaticScrollTarget = 0

// Clears the flag if `scrollend` never arrives, so preview scrolling cannot stay
// muted. Long enough to outlast any smooth scroll.
let programmaticScrollFallback: ReturnType<typeof setTimeout> | undefined
const PROGRAMMATIC_SCROLL_FALLBACK_MS = 1000

let scrollTimer: ReturnType<typeof setTimeout> | undefined

// Listeners are attached to `window` and `document`, which outlive any single
// call to init(). Guarding means a second call re-points the API without
// stacking a duplicate listener that would fire the same route twice.
let listenersAttached = false

// ── Scroll Synchronization ──────────────────────────────────────

interface RowMatch {
    row: HTMLElement
    start: number
    end: number
}

/** The row covering `line`, or the last row starting before it. */
function findRowForLine (line: number): RowMatch | null {
    let best: RowMatch | null = null
    for (const row of document.querySelectorAll<HTMLElement>('[data-line-start]')) {
        const start = parseInt(row.getAttribute('data-line-start') ?? '1', 10)
        const end = parseInt(row.getAttribute('data-line-end') ?? '1', 10)
        if (start <= line && line <= end) {
            return { row, start, end }
        }
        if (start > line) {
            break
        }
        best = { row, start, end }
    }
    return best
}

/** The first row whose bottom edge is below `scrollTop`. */
function findRowAtOffset (scrollTop: number): RowMatch | null {
    for (const row of document.querySelectorAll<HTMLElement>('[data-line-start]')) {
        if (row.offsetTop + row.offsetHeight > scrollTop) {
            return {
                row,
                start: parseInt(row.getAttribute('data-line-start') ?? '1', 10),
                end: parseInt(row.getAttribute('data-line-end') ?? '1', 10)
            }
        }
    }
    return null
}

/** Scroll so that `line` sits at the top of the view. */
export function scrollToLine (line: number): void {
    const match = findRowForLine(line)
    if (match == null) return

    const lineSpan = match.end - match.start
    // Interpolate within the row so a multi-line block scrolls proportionally
    // rather than snapping to its first line.
    const fraction = lineSpan > 0 ? (line - match.start) / lineSpan : 0
    const maxTop = Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
    const top = Math.min(maxTop, Math.max(0, match.row.offsetTop + (fraction * match.row.offsetHeight)))

    // Already there: no scroll happens and no scrollend would ever clear the flag.
    if (Math.abs(top - window.scrollY) < 1) return

    programmaticScroll = true
    programmaticScrollTarget = top
    // A report queued from before is stale now that the editor is driving.
    if (scrollTimer != null) clearTimeout(scrollTimer)
    scrollTimer = undefined
    if (programmaticScrollFallback != null) clearTimeout(programmaticScrollFallback)
    programmaticScrollFallback = setTimeout(endProgrammaticScroll, PROGRAMMATIC_SCROLL_FALLBACK_MS)

    window.scrollTo({ top, behavior: 'smooth' })
}

function endProgrammaticScroll (): void {
    programmaticScroll = false
    if (programmaticScrollFallback != null) clearTimeout(programmaticScrollFallback)
    programmaticScrollFallback = undefined
}

/**
 * End a scroll we started once it has settled at its target. A scroll retargeted
 * mid-flight, as happens while the editor keeps scrolling, can end the earlier
 * animation short of the latest target, and that must not clear the flag.
 */
export function handleScrollEnd (): void {
    if (programmaticScroll && Math.abs(window.scrollY - programmaticScrollTarget) < 1) {
        endProgrammaticScroll()
    }
}

/** Report the line now at the top of the view back to the extension. */
export function reportScrollPosition (): void {
    const scrollTop = window.scrollY
    const match = findRowAtOffset(scrollTop)
    if (match == null) return

    const height = match.row.offsetHeight
    const fraction = height > 0 ? Math.max(0, (scrollTop - match.row.offsetTop) / height) : 0
    const line = Math.round(match.start + (fraction * (match.end - match.start)))
    vscodeApi.postMessage({ type: 'scrolled', line })
}

// ── Link Handling ───────────────────────────────────────────────

/**
 * Scroll to the block an in-document link points at.
 *
 * Two hrefs land here. `#slug` is what the table of contents emits, matching a
 * heading's `id`. `internal:ID` is what authored links use, matching the
 * `data-anchor-id` written from a `%[text:anchor:ID]` source marker — a separate
 * attribute because `id` on a heading is already taken by the ToC slug.
 *
 * Returns false when the target does not exist. 100 of the corpus's 955
 * `internal:` links name an ID that appears nowhere in their own file, so a
 * missing target is an ordinary authoring error, not an exceptional case: the
 * click is swallowed rather than scrolling the reader somewhere arbitrary.
 */
export function scrollToAnchor (href: string): boolean {
    const target = href.startsWith('#')
        ? document.getElementById(href.slice(1))
        : document.querySelector<HTMLElement>(
            `[data-anchor-id="${cssEscape(href.slice('internal:'.length))}"]`
        )
    if (target == null) return false

    // Deliberately NOT setting programmaticScroll: the resulting scroll should
    // report back so the editor follows the reader to the destination.
    target.scrollIntoView({ behavior: 'smooth', block: 'start' })
    return true
}

/**
 * Quote a value for use inside an attribute selector. Anchor IDs are generated
 * (`H_EC05D1F2`) so this never fires in practice, but a hand-edited ID
 * containing a quote would otherwise build a malformed selector and throw.
 */
function cssEscape (value: string): string {
    return value.replace(/["\\]/g, '\\$&')
}

/**
 * Route a click on a link. Returns true if the click was handled and the
 * default action should be suppressed.
 *
 * Dispatch is on `data-link-type` rather than on the href, so the classification
 * rules live in the renderer and are not duplicated — and imperfectly — here.
 */
export function handleLinkClick (link: HTMLElement): boolean {
    const type = link.getAttribute('data-link-type') as LinkType | null
    const href = link.getAttribute('href')

    switch (type) {
        case 'anchor':
            return href != null ? scrollToAnchor(href) : false

        // Deliberately not handled. VS Code's own webview host already routes an
        // http(s) anchor through its opener service, which asks the user to
        // confirm an untrusted domain first. Posting `openUrl` as well reached
        // `openExternal`, which skips that confirmation — so the browser opened
        // immediately and the dialog then appeared for a page already open.
        //
        // Returning false cannot be replaced by preventDefault() here: the host's
        // listener sits on `window` (so it runs after this one) and does not test
        // defaultPrevented, meaning it fires whatever we do.
        case 'web':
            return false

        case 'file':
            if (href == null) return false
            vscodeApi.postMessage({ type: 'openFile', url: href })
            return true

        // The href is a MATLAB command, not a location. The extension decides
        // whether a session can run it and reports back if not.
        case 'matlab':
            if (href == null) return false
            vscodeApi.postMessage({
                type: 'runMatlabCommand',
                command: href.slice('matlab:'.length)
            })
            return true

        // The href names a documentation page, which only MATLAB can resolve. The
        // extension builds the command, since it needs the script's path, which
        // the webview does not have. Intercepted even with no href: letting it
        // reach the default action would navigate to a scheme the host cannot resolve.
        case 'docs':
            if (href == null) return true
            vscodeApi.postMessage({
                type: 'openDoc',
                id: href.slice('docid:'.length)
            })
            return true

        // Emitted without an href by design, so there is nothing to suppress.
        case 'unknown':
            return true

        default:
            return false
    }
}

// ── Message Handling ────────────────────────────────────────────

/** Act on a message from the extension host. Messages of an unknown type are ignored. */
export function handleMessage (msg: ExtToWebview): void {
    if (msg.type === 'scrollTo') {
        scrollToLine(msg.line)
    } else if (msg.type === 'rendering') {
        showRenderingIndicator()
    } else if (msg.type === 'renderDone') {
        hideRenderingIndicator()
    } else if (msg.type === 'update') {
        applyUpdate(msg.html, msg.styles, msg.blobs)
    } else if (msg.type === 'blobs') {
        cacheBlobs(msg.blobs)
        resolveBlobs()
    }
}

// ── Document Updates ────────────────────────────────────────────

// Data URIs by content hash; see `Blobs` in types.ts.
const blobCache = new Map<string, string>()

// The attributes a blob can fill, each carried as `data-blob-<attribute>` until resolved.
const BLOB_ATTRIBUTES = ['src', 'poster']

function cacheBlobs (blobs: Blobs): void {
    for (const [hash, uri] of Object.entries(blobs)) blobCache.set(hash, uri)
}

/**
 * Fill every blob reference in the document from the cache, returning every
 * hash referenced and those the cache does not hold.
 */
function resolveBlobs (): { referenced: Set<string>, missing: string[] } {
    const referenced = new Set<string>()
    const missing: string[] = []
    for (const attribute of BLOB_ATTRIBUTES) {
        const refAttribute = `data-blob-${attribute}`
        for (const el of document.querySelectorAll<HTMLElement>(`[${refAttribute}]`)) {
            const hash = el.getAttribute(refAttribute) ?? ''
            referenced.add(hash)
            const uri = blobCache.get(hash)
            if (uri == null) {
                if (!missing.includes(hash)) missing.push(hash)
                continue
            }
            el.setAttribute(attribute, uri)
            el.removeAttribute(refAttribute)
            // A <video> picks its source when created; a source filled in later needs a reload.
            if (el.tagName === 'SOURCE') (el.parentElement as HTMLVideoElement | null)?.load?.()
        }
    }
    return { referenced, missing }
}

/**
 * Replace the document's content in place. Unlike reloading the webview, this
 * keeps scroll position and script state, and sends no image twice.
 */
export function applyUpdate (html: string, styles: string, blobs: Blobs): void {
    cacheBlobs(blobs)

    const styleElement = document.getElementById(DOCUMENT_STYLES_ID)
    if (styleElement != null) styleElement.textContent = styles
    const content = document.querySelector('.document')
    if (content != null) content.innerHTML = html
    hideRenderingIndicator()

    const { referenced, missing } = resolveBlobs()
    // Hold only what this document uses. The extension prunes its record of
    // this cache the same way, so the two stay in step.
    for (const hash of [...blobCache.keys()]) {
        if (!referenced.has(hash)) blobCache.delete(hash)
    }
    if (missing.length > 0) {
        vscodeApi.postMessage({ type: 'needBlobs', hashes: missing })
    }
}

// ── Rendering Indicator ─────────────────────────────────────────

/**
 * Show the indicator over the current content. A finished render replaces the
 * whole document, indicator included, so only a render that ends without new
 * HTML needs hideRenderingIndicator().
 */
export function showRenderingIndicator (): void {
    if (document.querySelector(`.${RENDERING_INDICATOR_CLASS}`) != null) return
    document.body.insertAdjacentHTML('beforeend', renderingIndicatorHtml(l10n.t('Rendering…')))
}

/** Remove the "Rendering…" indicator, if it is showing. */
export function hideRenderingIndicator (): void {
    document.querySelector(`.${RENDERING_INDICATOR_CLASS}`)?.remove()
}

// ── Initialization ──────────────────────────────────────────────

/**
 * Start the webview: listen for the extension's messages, report scrolling back to it,
 * and route clicks on links and external videos.
 *
 * Safe to call again, as tests do: a later call only replaces `api`, and adds no listeners.
 *
 * @param api Posts messages to the extension: `acquireVsCodeApi()` in production, a mock in tests.
 */
export function init (api: VsCodeApi): void {
    vscodeApi = api

    if (listenersAttached) return
    listenersAttached = true

    window.addEventListener('message', (event: MessageEvent) => {
        handleMessage(event.data as ExtToWebview)
    })

    window.addEventListener('scroll', () => {
        if (programmaticScroll) return
        if (scrollTimer != null) clearTimeout(scrollTimer)
        scrollTimer = setTimeout(reportScrollPosition, 50)
    })

    window.addEventListener('scrollend', handleScrollEnd)

    document.addEventListener('click', (e: MouseEvent) => {
        const target = e.target as HTMLElement | null
        if (target == null) return

        const overlay = target.closest<HTMLElement>('.video-external .video-play-overlay')
        if (overlay != null) {
            const url = overlay.closest('.video-external')?.getAttribute('data-video-url')
            if (url != null && url !== '') {
                vscodeApi.postMessage({ type: 'openUrl', url })
            }
            return
        }

        const link = target.closest<HTMLElement>('a')
        if (link != null && handleLinkClick(link)) {
            e.preventDefault()
        }
    })
}

/** Reset module state between tests. */
export function resetState (): void {
    blobCache.clear()
    endProgrammaticScroll()
    programmaticScrollTarget = 0
    if (scrollTimer != null) clearTimeout(scrollTimer)
    scrollTimer = undefined
}
