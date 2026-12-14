// Copyright 2026 The MathWorks, Inc.

// Tests for the Live Script Preview webview module — drives the real production
// code against jsdom by injecting a mock VsCodeApi via init(). Each test builds a
// DOM skeleton matching what the renderer emits, exercises the module, then
// asserts against captured messages and DOM state.

import { expect } from 'chai'
import { init, handleLinkClick, handleMessage, scrollToAnchor, scrollToLine, resetState } from '../../livescriptpreview/webview'
import { WebviewToExt } from '../../livescriptpreview/types'

// ── Helpers ──────────────────────────────────────────────────────

let posted: WebviewToExt[] = []

const mockApi = {
    postMessage: (msg: WebviewToExt) => { posted.push(msg) }
}

/** Elements jsdom scrolled into view, in order. */
let scrolledInto: Element[] = []

function setBody (html: string): void {
    document.body.innerHTML = html
    // jsdom has no layout engine and so no scrollIntoView; record calls instead.
    for (const el of document.querySelectorAll('*')) {
        const stub = el as unknown as { scrollIntoView: () => void }
        stub.scrollIntoView = () => {
            scrolledInto.push(el)
        }
    }
}

/**
 * Lay out rows of the given heights for scroll tests, since jsdom has no layout:
 * each row covers ten source lines, and the page is 500px tall in a 100px view.
 */
function layOutRows (heights: number[]): void {
    setBody(heights.map((_, i) => `<div data-line-start="${(i * 10) + 1}" data-line-end="${(i * 10) + 10}"></div>`).join(''))
    let top = 0
    document.querySelectorAll<HTMLElement>('[data-line-start]').forEach((row, i) => {
        Object.defineProperty(row, 'offsetTop', { value: top, configurable: true })
        Object.defineProperty(row, 'offsetHeight', { value: heights[i], configurable: true })
        top += heights[i]
    })
    Object.defineProperty(document.documentElement, 'scrollHeight', { value: 500, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 100, configurable: true })
    setScrollY(0)
}

function setScrollY (y: number): void {
    Object.defineProperty(window, 'scrollY', { value: y, configurable: true })
}

const wait = async (ms: number): Promise<void> => await new Promise(resolve => setTimeout(resolve, ms))

/** Fire a scroll event at `y`, then wait out the listener's report debounce. */
async function scrollEventAt (y: number): Promise<void> {
    setScrollY(y)
    window.dispatchEvent(new Event('scroll'))
    await wait(80)
}

/** The single `<a>` in the current DOM. */
function link (): HTMLElement {
    const a = document.querySelector('a')
    expect(a, 'expected an anchor in the test DOM').to.not.equal(null)
    return a as HTMLElement
}

// ── Test Suites ──────────────────────────────────────────────────

suite('livescriptpreview webview', () => {
    setup(() => {
        posted = []
        scrolledInto = []
        resetState()
        init(mockApi)
        setBody('')
    })

    suite('handleLinkClick routing', () => {
        test('leaves a web link to the webview host', () => {
            // The host opens http(s) links through its own opener service, which
            // confirms an untrusted domain first. Handling it here too opened the
            // browser before that prompt could be answered.
            setBody('<a href="https://mathworks.com" data-link-type="web">x</a>')
            expect(handleLinkClick(link())).to.equal(false)
            expect(posted).to.deep.equal([])
        })

        test('sends a file link to the extension as openFile', () => {
            setBody('<a href="file:./helper.m" data-link-type="file">x</a>')
            expect(handleLinkClick(link())).to.equal(true)
            expect(posted).to.deep.equal([{ type: 'openFile', url: 'file:./helper.m' }])
        })

        test('handles an anchor link without messaging the extension', () => {
            setBody(
                '<a href="internal:H_1" data-link-type="anchor">x</a>' +
                '<p data-anchor-id="H_1">dest</p>'
            )
            expect(handleLinkClick(link())).to.equal(true)
            expect(posted).to.deep.equal([])
            expect(scrolledInto.length).to.equal(1)
        })

        test('sends a docs link to the extension as openDoc', () => {
            // Only the scheme is stripped: helpview takes the rest verbatim.
            setBody('<a href="docid:curvefit_ug#bvc9zzj" data-link-type="docs">x</a>')
            expect(handleLinkClick(link())).to.equal(true)
            expect(posted).to.deep.equal([{ type: 'openDoc', id: 'curvefit_ug#bvc9zzj' }])
        })

        test('still intercepts a docs link that has no href', () => {
            // Nothing to open, but the default action must not run either.
            setBody('<a data-link-type="docs">x</a>')
            expect(handleLinkClick(link())).to.equal(true)
            expect(posted).to.deep.equal([])
        })

        test('sends a matlab link to the extension as runMatlabCommand', () => {
            // The scheme is stripped here rather than in the extension, so what
            // crosses the boundary is a command MATLAB can evaluate as-is.
            setBody('<a href="matlab:open(\'x.mlx\')" data-link-type="matlab">x</a>')
            expect(handleLinkClick(link())).to.equal(true)
            expect(posted).to.deep.equal([
                { type: 'runMatlabCommand', command: "open('x.mlx')" }
            ])
        })

        test('does not post for a matlab link that has no href', () => {
            setBody('<a data-link-type="matlab">x</a>')
            expect(handleLinkClick(link())).to.equal(false)
            expect(posted).to.deep.equal([])
        })

        test('treats an unknown type as handled and posts nothing', () => {
            setBody('<a data-link-type="unknown" data-url="uri:123">x</a>')
            expect(handleLinkClick(link())).to.equal(true)
            expect(posted).to.deep.equal([])
        })

        test('leaves a link with no data-link-type alone', () => {
            setBody('<a href="https://mathworks.com">x</a>')
            expect(handleLinkClick(link())).to.equal(false)
            expect(posted).to.deep.equal([])
        })

        test('does not post for a typed link that has no href', () => {
            setBody('<a data-link-type="file">x</a>')
            expect(handleLinkClick(link())).to.equal(false)
            expect(posted).to.deep.equal([])
        })
    })

    suite('scrollToLine', () => {
        test('does not report its own smooth scroll back, however long it runs', async () => {
            // Reporting a position partway through the animation pulled the
            // editor back up behind where the user had scrolled it to.
            layOutRows([100, 100, 100, 100, 100])
            scrollToLine(21)
            await wait(200) // past the old 150ms window, mid-animation
            await scrollEventAt(120)
            expect(posted).to.deep.equal([])
        })

        test('reports user scrolling again once the scroll settles at its target', async () => {
            layOutRows([100, 100, 100, 100, 100])
            scrollToLine(21)
            setScrollY(200)
            window.dispatchEvent(new Event('scrollend'))

            await scrollEventAt(300)
            expect(posted).to.deep.equal([{ type: 'scrolled', line: 31 }])
        })

        test('stays muted when an earlier animation ends short of a retargeted scroll', async () => {
            layOutRows([100, 100, 100, 100, 100])
            scrollToLine(11)
            scrollToLine(31)
            setScrollY(100)
            window.dispatchEvent(new Event('scrollend'))

            await scrollEventAt(150)
            expect(posted).to.deep.equal([])
        })

        test('does not mute reporting when already at the target', async () => {
            // No scroll happens, so no scrollend would ever arrive to unmute.
            layOutRows([100, 100, 100, 100, 100])
            setScrollY(200)
            scrollToLine(21)

            await scrollEventAt(300)
            expect(posted).to.deep.equal([{ type: 'scrolled', line: 31 }])
        })

        test('clamps the target to the end of the page', async () => {
            // Asking for a row past the last full view settles at the bottom,
            // where scrollend reports a position that must count as arrived.
            layOutRows([100, 100, 100, 100, 100])
            scrollToLine(50) // the last row's end, 500px, beyond the 400px maximum
            expect((globalThis as unknown as { scrollRequests: Array<{ top: number }> }).scrollRequests.at(-1)?.top).to.equal(400)
            setScrollY(400)
            window.dispatchEvent(new Event('scrollend'))

            await scrollEventAt(300)
            expect(posted).to.deep.equal([{ type: 'scrolled', line: 31 }])
        })

        test('unmutes after a fallback delay if scrollend never arrives', async function () {
            this.timeout(3000)
            layOutRows([100, 100, 100, 100, 100])
            scrollToLine(21)
            await wait(1100)

            await scrollEventAt(300)
            expect(posted).to.deep.equal([{ type: 'scrolled', line: 31 }])
        })
    })

    suite('document updates', () => {
        const PAGE = '<style id="document-styles"></style><div class="document"><p>old</p></div>'

        test('replaces the content and styles in place, and clears the indicator', () => {
            setBody(PAGE)
            handleMessage({ type: 'rendering' })
            handleMessage({ type: 'update', html: '<p>new</p>', styles: 'p { color: red; }', blobs: {} })

            expect(document.querySelector('.document')?.innerHTML).to.equal('<p>new</p>')
            expect(document.getElementById('document-styles')?.textContent).to.equal('p { color: red; }')
            expect(document.querySelector('.rendering-indicator')).to.equal(null)
        })

        test('fills image references from the blobs sent with an update', () => {
            setBody(PAGE)
            handleMessage({ type: 'update', html: '<img data-blob-src="h1">', styles: '', blobs: { h1: 'data:image/png;base64,AAAA' } })

            const img = document.querySelector('img')
            expect(img?.getAttribute('src')).to.equal('data:image/png;base64,AAAA')
            expect(img?.hasAttribute('data-blob-src')).to.equal(false)
            expect(posted).to.deep.equal([])
        })

        test('reuses a cached image in a later update that does not resend it', () => {
            setBody(PAGE)
            handleMessage({ type: 'update', html: '<img data-blob-src="h1">', styles: '', blobs: { h1: 'data:A' } })
            handleMessage({ type: 'update', html: '<p>edited</p><img data-blob-src="h1">', styles: '', blobs: {} })

            expect(document.querySelector('img')?.getAttribute('src')).to.equal('data:A')
            expect(posted).to.deep.equal([])
        })

        test('asks for images it does not hold, then fills them in', () => {
            setBody(PAGE)
            handleMessage({ type: 'update', html: '<img data-blob-src="h1"><video data-blob-poster="h2"></video>', styles: '', blobs: {} })
            expect(posted).to.deep.equal([{ type: 'needBlobs', hashes: ['h1', 'h2'] }])

            handleMessage({ type: 'blobs', blobs: { h1: 'data:A', h2: 'data:B' } })
            expect(document.querySelector('img')?.getAttribute('src')).to.equal('data:A')
            expect(document.querySelector('video')?.getAttribute('poster')).to.equal('data:B')
        })

        test('drops cached images the new document no longer uses', () => {
            // The extension prunes its record of this cache the same way, so a
            // dropped image is resent if it is ever used again.
            setBody(PAGE)
            handleMessage({ type: 'update', html: '<img data-blob-src="h1">', styles: '', blobs: { h1: 'data:A' } })
            handleMessage({ type: 'update', html: '<p>no images</p>', styles: '', blobs: {} })
            handleMessage({ type: 'update', html: '<img data-blob-src="h1">', styles: '', blobs: {} })

            expect(posted).to.deep.equal([{ type: 'needBlobs', hashes: ['h1'] }])
        })
    })

    suite('rendering indicator', () => {
        const indicators = (): number => document.querySelectorAll('.rendering-indicator').length

        test('shows on a rendering message, once however many arrive', () => {
            setBody('<div class="document"><p>content</p></div>')
            handleMessage({ type: 'rendering' })
            handleMessage({ type: 'rendering' })
            expect(indicators()).to.equal(1)
            expect(document.querySelector('.document p')?.textContent).to.equal('content')
        })

        test('clears on a renderDone message', () => {
            handleMessage({ type: 'rendering' })
            handleMessage({ type: 'renderDone' })
            expect(indicators()).to.equal(0)
        })
    })

    suite('scrollToAnchor', () => {
        test('resolves a table of contents #slug against a heading id', () => {
            setBody('<h2 id="heading-setup">Setup</h2>')
            expect(scrollToAnchor('#heading-setup')).to.equal(true)
            expect(scrolledInto.length).to.equal(1)
        })

        test('resolves internal:ID against data-anchor-id, not id', () => {
            // A heading carries both: `id` is the ToC slug, `data-anchor-id` the
            // authored marker. The internal link must use the latter.
            setBody('<h3 id="heading-mixup" data-anchor-id="H_EC05D1F2">Mixup</h3>')
            expect(scrollToAnchor('internal:H_EC05D1F2')).to.equal(true)
            expect((scrolledInto[0] as HTMLElement).id).to.equal('heading-mixup')
        })

        test('reports failure for an internal link with no target', () => {
            // 100 corpus links name an ID that is absent from their own file.
            setBody('<p>no anchors here</p>')
            expect(scrollToAnchor('internal:H_MISSING')).to.equal(false)
            expect(scrolledInto).to.deep.equal([])
        })

        test('reports failure for a #slug with no matching id', () => {
            setBody('<p>no headings here</p>')
            expect(scrollToAnchor('#heading-absent')).to.equal(false)
        })

        test('picks the first element when an anchor id is duplicated', () => {
            // 11 corpus files repeat an ID across blocks, authored that way.
            setBody(
                '<p data-anchor-id="M_1" id="first">a</p>' +
                '<p data-anchor-id="M_1" id="second">b</p>'
            )
            expect(scrollToAnchor('internal:M_1')).to.equal(true)
            expect((scrolledInto[0] as HTMLElement).id).to.equal('first')
        })

        test('does not throw on an anchor id containing a quote', () => {
            setBody('<p>nothing</p>')
            expect(scrollToAnchor('internal:H_"broken')).to.equal(false)
        })
    })

    suite('click listener', () => {
        test('suppresses the default action for a routed link', () => {
            setBody('<a href="file:./helper.m" data-link-type="file">x</a>')
            const evt = new MouseEvent('click', { bubbles: true, cancelable: true })
            link().dispatchEvent(evt)
            expect(evt.defaultPrevented).to.equal(true)
            expect(posted).to.deep.equal([{ type: 'openFile', url: 'file:./helper.m' }])
        })

        test('routes a click on an element nested inside a link', () => {
            setBody('<a href="file:./helper.m" data-link-type="file"><strong id="b">x</strong></a>')
            document.getElementById('b')?.dispatchEvent(
                new MouseEvent('click', { bubbles: true, cancelable: true })
            )
            expect(posted).to.deep.equal([{ type: 'openFile', url: 'file:./helper.m' }])
        })

        test('leaves the default action for an untyped link', () => {
            setBody('<a href="https://mathworks.com">x</a>')
            const evt = new MouseEvent('click', { bubbles: true, cancelable: true })
            link().dispatchEvent(evt)
            expect(evt.defaultPrevented).to.equal(false)
        })

        test('leaves the default action for a web link', () => {
            // Same outcome as an untyped link, but for a different reason: the
            // type is recognized and deliberately delegated to the host.
            setBody('<a href="https://mathworks.com" data-link-type="web">x</a>')
            const evt = new MouseEvent('click', { bubbles: true, cancelable: true })
            link().dispatchEvent(evt)
            expect(evt.defaultPrevented).to.equal(false)
            expect(posted).to.deep.equal([])
        })

        test('still opens an external video overlay', () => {
            // Pre-existing behavior that the extraction must not regress.
            setBody(
                '<div class="video-external" data-video-url="https://youtu.be/x">' +
                '<div class="video-play-overlay" id="ov"></div></div>'
            )
            document.getElementById('ov')?.dispatchEvent(
                new MouseEvent('click', { bubbles: true, cancelable: true })
            )
            expect(posted).to.deep.equal([{ type: 'openUrl', url: 'https://youtu.be/x' }])
        })

        test('ignores a click that hits no link', () => {
            setBody('<p id="p">plain text</p>')
            document.getElementById('p')?.dispatchEvent(
                new MouseEvent('click', { bubbles: true, cancelable: true })
            )
            expect(posted).to.deep.equal([])
        })
    })
})
