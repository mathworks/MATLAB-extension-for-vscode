// Copyright 2026 The MathWorks, Inc.

// Tests for taking data URIs out of rendered HTML, so each image is sent to the
// preview's webview once rather than with every update.

import { expect } from 'chai'
import { extractBlobs, resolveLocalImages } from '../../livescriptpreview/blobs'

suite('livescriptpreview blobs', () => {
    test('replaces image, video source and poster URIs with hash references', () => {
        const { html, blobs } = extractBlobs(
            '<img src="data:image/png;base64,AAAA"><video poster="data:image/png;base64,BBBB"><source src="data:video/mp4;base64,CCCC"></video>'
        )
        const hashes = Object.keys(blobs)
        expect(hashes.length).to.equal(3)
        expect(html).to.equal(
            `<img data-blob-src="${hashes[0]}"><video data-blob-poster="${hashes[1]}"><source data-blob-src="${hashes[2]}"></video>`
        )
        expect(Object.values(blobs)).to.deep.equal([
            'data:image/png;base64,AAAA', 'data:image/png;base64,BBBB', 'data:video/mp4;base64,CCCC'
        ])
    })

    test('gives the same image the same hash, so repeats are sent once', () => {
        const { html, blobs } = extractBlobs('<img src="data:A"> <img src="data:A">')
        const [hash] = Object.keys(blobs)
        expect(Object.keys(blobs).length).to.equal(1)
        expect(html).to.equal(`<img data-blob-src="${hash}"> <img data-blob-src="${hash}">`)
    })

    test('caches the URI as written, undoing the renderer\'s attribute escaping', () => {
        const { blobs } = extractBlobs('<img src="data:image/svg+xml,&lt;svg a=&quot;1&quot;&gt;&amp;">')
        expect(Object.values(blobs)).to.deep.equal(['data:image/svg+xml,<svg a="1">&'])
    })

    test('leaves non-data URIs and data-* attributes alone', () => {
        const html = '<img src="https://img.youtube.com/x.jpg"><div data-src="data:A"></div>'
        expect(extractBlobs(html)).to.deep.equal({ html, blobs: {} })
    })
})

suite('livescriptpreview local images', () => {
    const resolve = (relativePath: string): string => `https://webview/scripts/${relativePath}`

    test('resolves a relative image against the script\'s folder', () => {
        expect(resolveLocalImages('<img alt="a" data-local-src="public/a.gif">', resolve))
            .to.equal('<img alt="a" src="https://webview/scripts/public/a.gif">')
    })

    test('leaves a path that could leave the script\'s folder unresolved', () => {
        for (const path of ['../secret.png', 'public/../../x.png', 'a\\..\\b.png']) {
            const html = `<img data-local-src="${path}">`
            expect(resolveLocalImages(html, resolve), path).to.equal(html)
        }
    })

    test('leaves every image unresolved when the script has no folder', () => {
        const html = '<img data-local-src="a.gif">'
        expect(resolveLocalImages(html, undefined)).to.equal(html)
    })

    test('escapes the resolved URI into the attribute', () => {
        expect(resolveLocalImages('<img data-local-src="a&amp;b.gif">', p => `https://w/${p}?"`))
            .to.equal('<img src="https://w/a&amp;b.gif?&quot;">')
    })
})
