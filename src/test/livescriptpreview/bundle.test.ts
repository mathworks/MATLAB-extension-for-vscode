// Copyright 2026 The MathWorks, Inc.

// Guards the coupling between the script the preview's HTML asks for and the
// bundle webpack actually produces.
//
// Nothing else enforces this. The webpack output filename and the filename in
// getShellHtml are written independently, and a mismatch does not fail the build:
// the webview renders correctly and silently has no JavaScript. That failure has
// already happened once here for a related reason — a development-mode devtool
// emitted eval(), which the preview's CSP blocked — and it presents identically,
// as scroll sync and link handling simply not working.

import { expect } from 'chai'
import * as fs from 'fs'
import * as path from 'path'
import { LiveScriptPreviewPanel } from '../../livescriptpreview/LiveScriptPreviewPanel'

// ── Helpers ──────────────────────────────────────────────────────

const repoRoot = path.resolve(__dirname, '..', '..', '..')

/**
 * The HTML the panel builds for a webview, with URI handling that matches how
 * VS Code rewrites a local resource path.
 */
function getPreviewHtml (): string {
    const panel = new LiveScriptPreviewPanel({ path: '/ext' } as never)
    const webview = {
        asWebviewUri: (uri: { path: string }) => ({
            toString: () => `https://file%2B.vscode-resource.test${uri.path}`
        }),
        cspSource: 'https://file%2B.vscode-resource.test'
    }
    // getShellHtml is private; the coupling it owns is what needs guarding, and
    // reaching it directly beats rendering a whole document to observe one URL.
    const asTestable = panel as unknown as {
        getShellHtml: (w: unknown) => string
    }
    return asTestable.getShellHtml.call(panel, webview)
}

interface BundleConfig {
    entry: string
    output: { filename: string }
}

/** The webpack configs, one per emitted bundle. */
function webpackBundles (): BundleConfig[] {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require(path.join(repoRoot, 'webpack.config.js')) as BundleConfig[]
}

/** Every `src` the preview's HTML loads a script from. */
function scriptSources (html: string): string[] {
    return [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map(m => m[1])
}

// ── Test Suites ──────────────────────────────────────────────────

suite('livescriptpreview bundle wiring', () => {
    test('the script the HTML requests is one webpack emits', () => {
        const emitted = webpackBundles().map(bundle => bundle.output.filename)

        const requested = scriptSources(getPreviewHtml())
        expect(requested.length, 'expected the preview to load exactly one script').to.equal(1)

        const basename = path.posix.basename(requested[0])
        expect(
            emitted,
            `the preview requests '${basename}', but webpack emits only ${emitted.join(', ')}`
        ).to.include(basename)
    })

    test('the webpack entry for the requested bundle has a source file', () => {
        // A correct output filename whose entry points at a moved or deleted
        // file would still satisfy the check above while emitting nothing usable.
        const basename = path.posix.basename(scriptSources(getPreviewHtml())[0])

        const bundle = webpackBundles().find(b => b.output.filename === basename)
        expect(bundle, `no webpack config emits '${basename}'`).to.not.equal(undefined)

        const sourcePath = path.resolve(repoRoot, (bundle as BundleConfig).entry)
        expect(
            fs.existsSync(sourcePath),
            `webpack entry for '${basename}' points at a missing file: ${sourcePath}`
        ).to.equal(true)
    })

    test('the bundle is loaded with the same nonce the CSP grants', () => {
        // The CSP allows scripts by nonce. A script tag carrying a different
        // nonce, or none, is blocked with no build-time complaint.
        const html = getPreviewHtml()

        const cspNonce = html.match(/script-src 'nonce-([^']+)'/)?.[1]
        expect(cspNonce, 'expected a nonce in the CSP script-src').to.not.equal(undefined)

        const tagNonce = html.match(/<script\b[^>]*\bnonce="([^"]+)"/)?.[1]
        expect(tagNonce, 'expected a nonce on the script tag').to.equal(cspNonce)
    })

    test('the CSP blocks form submission and frames', () => {
        // form-action does not fall back to default-src, so dropping it from the
        // policy leaves form submission unrestricted. frame-src does fall back,
        // and is stated explicitly so the policy does not depend on that.
        const csp = getPreviewHtml().match(/Content-Security-Policy"\s+content="([^"]+)"/)?.[1]
        expect(csp, 'expected a CSP meta tag').to.not.equal(undefined)
        expect(csp).to.include("form-action 'none'")
        expect(csp).to.include("frame-src 'none'")
    })

    test('the localization bundle is embedded before the script that reads it', () => {
        // configureWebviewLocalization() reads it once, at startup. Missing or late, the
        // webview's strings stay in English with no error.
        const html = getPreviewHtml()
        const bundleAt = html.indexOf('id="vscode-l10n-bundle"')
        const scriptAt = html.search(/<script\b[^>]*\bsrc=/)
        expect(bundleAt, 'expected the l10n bundle script tag').to.be.greaterThan(-1)
        expect(bundleAt, 'the l10n bundle must precede the webview script').to.be.lessThan(scriptAt)
    })

    test('the bundle URL is rewritten for the webview, not left a plain path', () => {
        // asWebviewUri must be applied. A raw disk path loads nothing in a
        // webview and, like the other failures here, does so silently.
        const src = scriptSources(getPreviewHtml())[0]
        expect(src.startsWith('https://'), `script src is not a webview URI: ${src}`).to.equal(true)
    })

    test('a built bundle on disk contains no eval', () => {
        // The CSP grants script-src by nonce only, with no 'unsafe-eval', so an
        // eval-based webpack devtool disables the whole webview. Skipped when the
        // bundle has not been built, so a source-only checkout still passes.
        const basename = path.posix.basename(scriptSources(getPreviewHtml())[0])
        const bundlePath = path.join(repoRoot, 'out', basename)
        if (!fs.existsSync(bundlePath)) return

        const contents = fs.readFileSync(bundlePath, 'utf8')
        expect(
            /\beval\(/.test(contents),
            `${basename} contains eval(), which the preview's CSP blocks — check webpack's devtool`
        ).to.equal(false)
    })
})
