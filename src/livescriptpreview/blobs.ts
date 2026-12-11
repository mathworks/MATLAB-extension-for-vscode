// Copyright 2026 The MathWorks, Inc.

// Post-processing of rendered HTML for the webview, for the image sources only
// the extension can handle.
//
// Data URIs are taken out, so the webview receives each image once rather than
// with every update. In a document with many plot outputs they are most of the
// HTML: 8.5 MB of the 9.6 MB in one 28-image file.
//
// Relative image paths, which the renderer leaves as `data-local-src` since it
// does not know where the script is, are resolved against the script's folder.

import type { Blobs } from './types'

// A data URI in an attribute the renderer emits one in: `src` on <img> and on a
// video's <source>, `poster` on <video>. The leading space keeps a `data-src`
// from matching. Text cannot match, since the renderer escapes its quotes.
const DATA_URI_ATTRIBUTE = /(?<=\s)(src|poster)="(data:[^"]*)"/g

// An image the renderer could not place: a path relative to the script's folder.
const LOCAL_SRC_ATTRIBUTE = /(?<=\s)data-local-src="([^"]*)"/g

/**
 * Point each relative image at the file beside the script, as a `src` from
 * `resolve`. A path that could leave the script's folder, through a `..`
 * segment, is left unresolved, as is everything when `resolve` is undefined
 * (an untitled script has no folder). Unresolved images show their alt text.
 */
export function resolveLocalImages (html: string, resolve: ((relativePath: string) => string) | undefined): string {
    if (resolve == null) return html
    return html.replace(LOCAL_SRC_ATTRIBUTE, (match, escaped: string) => {
        const relativePath = unescapeAttribute(escaped)
        if (relativePath.split(/[/\\]/).includes('..')) return match
        return `src="${escapeAttribute(resolve(relativePath))}"`
    })
}

function escapeAttribute (value: string): string {
    return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
}

/** Undo the renderer's attribute escaping, so the cached URI is the real one. */
function unescapeAttribute (value: string): string {
    return value
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
}

/**
 * Replace each data URI in `html` with a reference to it by content hash, e.g.
 * `src="data:..."` becomes `data-blob-src="<hash>"`, and return the URIs by hash.
 */
export function extractBlobs (html: string): { html: string, blobs: Blobs } {
    const blobs: Blobs = {}
    const stripped = html.replace(DATA_URI_ATTRIBUTE, (_match, attribute: string, escaped: string) => {
        const uri = unescapeAttribute(escaped)
        const hash = contentHash(uri)
        blobs[hash] = uri
        return `data-blob-${attribute}="${hash}"`
    })
    return { html: stripped, blobs }
}

/**
 * A key for `value` that is the same for the same content, so an image repeated
 * across updates is sent to the webview once.
 *
 * This is not Node's `crypto`, which VS Code for the Web does not have, and not
 * the Web Crypto API, whose digest is async. The key only has to tell images
 * apart, not resist an attacker: cyrb53 (a public-domain 53-bit string hash) plus
 * the length makes an accidental collision, which would show one image in place
 * of another, vanishingly unlikely for the images in one document.
 */
function contentHash (value: string): string {
    let h1 = 0xdeadbeef
    let h2 = 0x41c6ce57
    for (let i = 0; i < value.length; i++) {
        const ch = value.charCodeAt(i)
        h1 = Math.imul(h1 ^ ch, 2654435761)
        h2 = Math.imul(h2 ^ ch, 1597334677)
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507)
    h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909)
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507)
    h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909)
    const hash = 4294967296 * (2097151 & h2) + (h1 >>> 0)
    return `${hash.toString(16)}-${value.length.toString(16)}`
}
