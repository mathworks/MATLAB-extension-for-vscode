// Copyright 2026 The MathWorks, Inc.
import { VSCodeTester } from '../tools/tester/VSCodeTester'
import { LiveScriptPreviewTester } from '../tools/tester/LiveScriptPreviewTester'
import { Key } from 'selenium-webdriver'
import { before, afterEach, after } from 'mocha'

/**
 * End-to-end tests for the Live Script Preview: the real extension, renderer and
 * webview, under the real CSP, in a running VS Code. The unit tests in
 * test/livescriptpreview fake VS Code; these cover what only shows up in the host,
 * such as the bundle loading, groups and focus, and messages crossing the webview.
 *
 * Fixtures (test-files):
 * - hLiveScript1.m: heading, paragraph, equation, a file link, an output
 * - hLiveScript2.m: heading and paragraph, for following and editing
 * - hLiveScript3.m: long enough to scroll
 * - hLiveScriptBinary.mlx: a live script in the binary format, which is not previewed
 * - hScript1.m (shared): a plain script, also the file link's target
 *
 * `MATLAB.showLiveScriptPreviewAutomatically` is on by default, so opening a fixture
 * opens its preview.
 */
suite('Live Script Preview UI Tests', function () {
    let vs: VSCodeTester
    let preview: LiveScriptPreviewTester

    before(async function () {
        vs = new VSCodeTester()
        preview = new LiveScriptPreviewTester(vs)
    })

    afterEach(async function () {
        await preview.closeAllEditorTabs()
        await preview.assertPreviewTabCount(0, 'all previews closed between tests')
    })

    after(async function () {
        // The preview needs no MATLAB, but the extension connects on activation by default
        // (MATLAB.matlabConnectionTiming is "onStart"), so disconnect as the other suites do.
        await vs.disconnectFromMATLAB()
    })

    test('Opens a preview beside a live script and renders it', async function () {
        await vs.openEditor('hLiveScript1.m')

        await preview.assertTabOpen('Preview hLiveScript1.m', 'preview opens automatically')
        await preview.assertTabInGroup('hLiveScript1.m', 0, 'script stays in the first group')
        await preview.assertTabInGroup('Preview hLiveScript1.m', 1, 'preview opens to the side')

        // Rendered content arriving at all means the bundle loaded under the CSP.
        await preview.assertContains('Preview Fixture One', 'heading renders')
        await preview.assertContains('This paragraph comes from hLiveScript1.', 'text renders')
        await preview.assertContains('x = 1', 'output renders')
        await preview.assertHasElement('math', 'equation renders')
    })

    test('Updates the preview as the script is edited', async function () {
        const editor = await vs.openEditor('hLiveScript2.m')
        await preview.assertContains('This paragraph comes from hLiveScript2.', 'initial text renders')

        await preview.focusTab('hLiveScript2.m')
        await editor.setCursor(2, 1)
        await preview.typeIntoFocusedEditor(Key.END + ' Edited in the editor.')

        await preview.assertContains('This paragraph comes from hLiveScript2. Edited in the editor.',
            'edit appears in the preview')

        await vs.closeActiveEditor() // discards the edit
    })

    test('Follows the active live script', async function () {
        await vs.openEditor('hLiveScript1.m')
        await preview.assertTabOpen('Preview hLiveScript1.m')
        await preview.assertContains('Preview Fixture One')

        await vs.openEditor('hLiveScript2.m')

        await preview.assertTabOpen('Preview hLiveScript2.m', 'preview retitles to the new script')
        await preview.assertTabNotOpen('Preview hLiveScript1.m')
        await preview.assertPreviewTabCount(1, 'the same preview is reused')
        await preview.assertContains('Preview Fixture Two', 'preview shows the new script')
        await preview.assertNotContains('Preview Fixture One', 'old content is gone')
    })

    test('Keeps a locked preview on its script', async function () {
        await vs.openEditor('hLiveScript1.m')
        await preview.assertTabOpen('Preview hLiveScript1.m')

        // Through the preview's title bar button: running the command from the palette would
        // move focus off the preview first (see clickEditorAction).
        await preview.focusTab('Preview hLiveScript1.m')
        await preview.clickEditorAction('Preview hLiveScript1.m', 'Lock Preview')
        await preview.assertTabOpen('[Preview] hLiveScript1.m', 'locked preview is retitled')

        await preview.focusTab('hLiveScript1.m')
        await vs.openEditor('hLiveScript2.m')

        // With no following preview left, the new script gets one of its own.
        await preview.assertTabOpen('Preview hLiveScript2.m', 'new script gets a following preview')
        await preview.assertTabOpen('[Preview] hLiveScript1.m', 'locked preview stays on its script')
        await preview.assertPreviewTabCount(2)
        await preview.assertContains('Preview Fixture One', 'locked preview still shows its script')
        await preview.assertContains('Preview Fixture Two')
    })

    test('Opens a file link in the script\'s group, not over the preview', async function () {
        await vs.openEditor('hLiveScript1.m')
        await preview.assertContains('Open hScript1')

        await preview.clickLink('Open hScript1')

        await preview.assertTabInGroup('hScript1.m', 0, 'file opens beside the script, resolved relative to it')
        await preview.assertTabInGroup('Preview hLiveScript1.m', 1, 'preview is not covered')
    })

    test('Scrolls the preview with the editor', async function () {
        const editor = await vs.openEditor('hLiveScript3.m')
        await preview.assertContains('Final paragraph of hLiveScript3.')

        await preview.focusTab('hLiveScript3.m')
        await editor.setCursor(170, 1)

        await preview.assertScrolledPast('Final paragraph of hLiveScript3.', 500,
            'preview scrolls when the editor scrolls down')
    })

    test('Does not open a preview for a plain .m file', async function () {
        await vs.openEditor('hScript1.m')
        await preview.assertTabOpen('hScript1.m', 'file opened')

        await preview.assertNoPreviewOpens('a script without live script markup gets no preview')
    })

    test('Does not open a preview for a binary .mlx live script', async function () {
        // Only the plain text Live Code format (.m) is previewed; a .mlx is a zip archive.
        await vs.openEditor('hLiveScriptBinary.mlx')
        await preview.assertTabOpen('hLiveScriptBinary.mlx', 'file opened')

        await preview.assertNoPreviewOpens('a .mlx live script gets no preview')
    })

    // Last: a dismissal lasts while the script stays open, so it is kept out of the other tests' way.
    test('Does not reopen a closed preview until asked', async function () {
        await vs.openEditor('hLiveScript1.m')
        await preview.assertTabOpen('Preview hLiveScript1.m')

        await preview.closeTab('Preview hLiveScript1.m')
        await preview.assertPreviewTabCount(0, 'preview closed')

        // Switching away and back would auto-open a preview that was not dismissed.
        await vs.openEditor('hScript1.m')
        await preview.focusTab('hLiveScript1.m')
        await preview.assertNoPreviewOpens('closed preview stays closed', 3000)

        await vs.executeCommand('matlab.openLiveScriptPreviewToSide')
        await preview.assertTabOpen('Preview hLiveScript1.m', 'the command reopens it')
        await preview.assertContains('Preview Fixture One')
    })
})
