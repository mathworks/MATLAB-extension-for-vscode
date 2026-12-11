// Copyright 2026 The MathWorks, Inc.

// Tests for what the panel does with a `matlab:` link once the webview has
// handed one over. The interesting behavior is all in the no-session path: the
// preview opens without a MATLAB connection, so a click that cannot run has to
// say so rather than disappear.

import { expect } from 'chai'
import { LiveScriptPreviewPanel } from '../../livescriptpreview/LiveScriptPreviewPanel'
import { MatlabSession } from '../../livescriptpreview/types'

// ── Helpers ──────────────────────────────────────────────────────

// mock-require hands every importer the same object, so assigning here replaces
// what the panel calls. Reached through require because the real vscode
// namespace's members are not writable through an import binding.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const vscodeMock = require('vscode') as {
    window: {
        showWarningMessage: (msg: string, ...actions: string[]) => Promise<string | undefined>
        visibleTextEditors: Array<{ document: unknown, viewColumn?: number }>
        showTextDocument: (doc: unknown, options: unknown) => Promise<unknown>
    }
    workspace: { openTextDocument: (uri: unknown) => Promise<unknown> }
    commands: { executeCommand: (command: string, ...args: unknown[]) => Promise<unknown> }
    ViewColumn: { Active: number, Beside: number }
}

interface Warning { message: string, actions: string[] }

let warnings: Warning[] = []
let executed: string[] = []

/** What the next showWarningMessage resolves to, i.e. the button the user picks. */
let warningChoice: string | undefined

/** Commands a session was asked to evaluate. */
let evaluated: string[] = []

function session (connected: boolean): MatlabSession {
    return {
        isConnected: () => connected,
        evaluate: (command: string) => { evaluated.push(command) }
    }
}

/**
 * Invoke the panel's `matlab:` link handler.
 *
 * Private, and deliberately reached directly: driving it through a real webview
 * message would mean standing up a WebviewPanel to observe one branch.
 */
async function runMatlabCommand (panel: LiveScriptPreviewPanel, command: string): Promise<void> {
    const asTestable = panel as unknown as {
        runMatlabCommand: (command: string) => Promise<void>
    }
    await asTestable.runMatlabCommand.call(panel, command)
}

/** Invoke the panel's `docid:` link handler for a script at `scriptPath`. */
async function openDocLink (panel: LiveScriptPreviewPanel, scriptPath: string, id: string): Promise<void> {
    const asTestable = panel as unknown as {
        openDocLink: (inst: unknown, id: string) => Promise<void>
    }
    const inst = { document: { uri: { fsPath: scriptPath } } }
    await asTestable.openDocLink.call(panel, inst, id)
}

function panelWith (matlabSession?: MatlabSession): LiveScriptPreviewPanel {
    return new LiveScriptPreviewPanel({ path: '/ext' } as never, matlabSession)
}

// ── Test Suites ──────────────────────────────────────────────────

suite('livescriptpreview matlab links', () => {
    let originalWarn: typeof vscodeMock.window.showWarningMessage
    let originalExecute: typeof vscodeMock.commands.executeCommand

    setup(() => {
        warnings = []
        executed = []
        evaluated = []
        warningChoice = undefined

        originalWarn = vscodeMock.window.showWarningMessage
        originalExecute = vscodeMock.commands.executeCommand

        vscodeMock.window.showWarningMessage = async (message: string, ...actions: string[]) => {
            warnings.push({ message, actions })
            return warningChoice
        }
        vscodeMock.commands.executeCommand = async (command: string) => {
            executed.push(command)
            return undefined
        }
    })

    teardown(() => {
        vscodeMock.window.showWarningMessage = originalWarn
        vscodeMock.commands.executeCommand = originalExecute
    })

    test('evaluates the command when MATLAB is connected', async () => {
        await runMatlabCommand(panelWith(session(true)), "open('x.mlx')")

        expect(evaluated).to.deep.equal(["open('x.mlx')"])
        expect(warnings).to.deep.equal([])
    })

    test('warns instead of evaluating when MATLAB is disconnected', async () => {
        await runMatlabCommand(panelWith(session(false)), "open('x.mlx')")

        expect(evaluated).to.deep.equal([])
        expect(warnings.length).to.equal(1)
        expect(warnings[0].actions).to.deep.equal(['Connect to MATLAB'])
    })

    test('the warning tells the user to retry the click themselves', async () => {
        // The command is not queued, so connecting alone does nothing. If that
        // wording is lost, the user is left waiting for something to happen.
        await runMatlabCommand(panelWith(session(false)), 'x')

        expect(warnings[0].message).to.match(/not connected/i)
        expect(warnings[0].message).to.match(/retry/i)
    })

    test('explains that MATLAB is unavailable when the preview has no session', async () => {
        // VS Code for the Web creates the preview without a session, since MATLAB
        // can never connect there. Its connection command is not registered either,
        // so offering to connect would only fail: say why the link cannot work.
        await runMatlabCommand(panelWith(undefined), 'x')

        expect(warnings.length).to.equal(1)
        expect(warnings[0].actions).to.deep.equal([])
        expect(warnings[0].message).to.match(/Visual Studio Code for the Web/)
        expect(warnings[0].message).to.not.match(/not connected/i)
        expect(executed).to.deep.equal([])
    })

    test('runs the connection command when the user accepts the offer', async () => {
        warningChoice = 'Connect to MATLAB'
        await runMatlabCommand(panelWith(session(false)), 'x')

        expect(executed).to.deep.equal(['matlab.changeMatlabConnection'])
    })

    test('does not connect, or evaluate, when the warning is dismissed', async () => {
        // Offering to connect is not the same as connecting: a click on a link
        // must not start a MATLAB session by itself.
        warningChoice = undefined
        await runMatlabCommand(panelWith(session(false)), 'x')

        expect(executed).to.deep.equal([])
        expect(evaluated).to.deep.equal([])
    })

    // A `docid:` link needs a session just as a `matlab:` link does, and must
    // behave the same way with or without one. These compare the two directly
    // rather than restating the expected warning, so they fail if either drifts.
    suite('docid links', () => {
        const script = 'C:\\scripts\\FitLowessModelsExample.m'

        test('evaluates helpview with the script path and the verbatim id', async () => {
            await openDocLink(panelWith(session(true)), script, 'curvefit_ug#bvc9zzj')

            expect(evaluated).to.deep.equal([
                "helpview('docid', 'C:\\scripts\\FitLowessModelsExample.m', 'curvefit_ug#bvc9zzj')"
            ])
            expect(warnings).to.deep.equal([])
        })

        test('passes every corpus id form through unchanged', async () => {
            const panel = panelWith(session(true))
            for (const id of ['signal_ug#mw_9ae14c4e', 'signal_ug.mw_9ae14c4e', '#mw_9ae14c4e']) {
                await openDocLink(panel, script, id)
            }

            expect(evaluated.map(c => c.match(/, '([^']*)'\)$/)?.[1])).to.deep.equal([
                'signal_ug#mw_9ae14c4e', 'signal_ug.mw_9ae14c4e', '#mw_9ae14c4e'
            ])
        })

        test('doubles quotes so a path containing one stays a valid command', async () => {
            await openDocLink(panelWith(session(true)), "C:\\o'brien\\x.m", 'a#b')

            expect(evaluated).to.deep.equal(["helpview('docid', 'C:\\o''brien\\x.m', 'a#b')"])
        })

        test('shows the same warning as a matlab link when disconnected', async () => {
            await runMatlabCommand(panelWith(session(false)), 'x')
            const matlabWarnings = warnings
            warnings = []

            await openDocLink(panelWith(session(false)), script, 'a#b')

            expect(evaluated).to.deep.equal([])
            expect(warnings).to.deep.equal(matlabWarnings)
        })

        test('shows the same warning as a matlab link with no session at all', async () => {
            await runMatlabCommand(panelWith(undefined), 'x')
            const matlabWarnings = warnings
            warnings = []

            await openDocLink(panelWith(undefined), script, 'a#b')

            expect(warnings).to.deep.equal(matlabWarnings)
        })

        test('runs the connection command when the user accepts the offer', async () => {
            warningChoice = 'Connect to MATLAB'
            await openDocLink(panelWith(session(false)), script, 'a#b')

            expect(executed).to.deep.equal(['matlab.changeMatlabConnection'])
            expect(evaluated).to.deep.equal([])
        })

        test('does not connect, or evaluate, when the warning is dismissed', async () => {
            warningChoice = undefined
            await openDocLink(panelWith(session(false)), script, 'a#b')

            expect(executed).to.deep.equal([])
            expect(evaluated).to.deep.equal([])
        })
    })
})

suite('livescriptpreview file links', () => {
    // The click arrives from the webview, so VS Code's active group is the
    // preview's. Without an explicit column the file opened on top of the preview.

    const scriptDoc = { uri: { path: '/scripts/outputsOOO.m', fsPath: '/scripts/outputsOOO.m' } }
    const opened = { uri: 'opened' }

    let shown: Array<{ doc: unknown, options: { viewColumn?: number, preview?: boolean } }> = []
    let originals: {
        visible: typeof vscodeMock.window.visibleTextEditors
        show: typeof vscodeMock.window.showTextDocument
        open: typeof vscodeMock.workspace.openTextDocument
    }

    async function openFileLink (url: string): Promise<void> {
        const panel = panelWith(undefined) as unknown as {
            openFileLink: (inst: unknown, url: string) => Promise<void>
        }
        await panel.openFileLink({ document: scriptDoc }, url)
    }

    setup(() => {
        shown = []
        originals = {
            visible: vscodeMock.window.visibleTextEditors,
            show: vscodeMock.window.showTextDocument,
            open: vscodeMock.workspace.openTextDocument
        }
        vscodeMock.workspace.openTextDocument = async () => opened
        vscodeMock.window.showTextDocument = async (doc, options) => {
            shown.push({ doc, options: options as { viewColumn?: number, preview?: boolean } })
            return undefined
        }
    })

    teardown(() => {
        vscodeMock.window.visibleTextEditors = originals.visible
        vscodeMock.window.showTextDocument = originals.show
        vscodeMock.workspace.openTextDocument = originals.open
    })

    test('opens in the column of the live script\'s editor', async () => {
        vscodeMock.window.visibleTextEditors = [
            { document: { uri: 'other' }, viewColumn: 3 },
            { document: scriptDoc, viewColumn: 1 }
        ]
        await openFileLink('./helper.m')

        expect(shown.length).to.equal(1)
        expect(shown[0].doc).to.equal(opened)
        expect(shown[0].options.viewColumn).to.equal(1)
    })

    test('opens beside the preview when the script\'s editor is not visible', async () => {
        // Never the unspecified default, which is the preview's own group.
        vscodeMock.window.visibleTextEditors = [{ document: { uri: 'other' }, viewColumn: 3 }]
        await openFileLink('./helper.m')

        expect(shown[0].options.viewColumn).to.equal(vscodeMock.ViewColumn.Beside)
    })

    test('opens as a permanent tab, not a preview tab', async () => {
        vscodeMock.window.visibleTextEditors = [{ document: scriptDoc, viewColumn: 1 }]
        await openFileLink('./helper.m')

        expect(shown[0].options.preview).to.equal(false)
    })
})

suite('livescriptpreview lock', () => {
    // Lock and Unlock each show only in the state they change, but a menu can be
    // stale by the time it is clicked. They must set the state, never flip it.

    interface FakeInstance { panel: { active: boolean, title: string }, document: { fileName: string }, locked: boolean }

    let contextUpdates: unknown[][] = []
    let originalExecute: typeof vscodeMock.commands.executeCommand

    function panelWithPreview (locked: boolean): { panel: LiveScriptPreviewPanel, inst: FakeInstance } {
        const panel = panelWith(undefined)
        const inst: FakeInstance = {
            panel: { active: true, title: '' },
            document: { fileName: '/scripts/outputsOOO.m' },
            locked
        }
        ;(panel as unknown as { instances: FakeInstance[] }).instances = [inst]
        return { panel, inst }
    }

    setup(() => {
        contextUpdates = []
        originalExecute = vscodeMock.commands.executeCommand
        vscodeMock.commands.executeCommand = async (command: string, ...args: unknown[]) => {
            if (command === 'setContext') contextUpdates.push(args)
            return undefined
        }
    })

    teardown(() => {
        vscodeMock.commands.executeCommand = originalExecute
    })

    test('locking marks the preview locked and updates the context key', () => {
        const { panel, inst } = panelWithPreview(false)
        panel.setLocked(true)

        expect(inst.locked).to.equal(true)
        expect(inst.panel.title).to.equal('[Preview] outputsOOO.m')
        expect(contextUpdates).to.deep.equal([['matlab.previewIsLocked', true]])
    })

    test('unlocking marks the preview unlocked and updates the context key', () => {
        const { panel, inst } = panelWithPreview(true)
        panel.setLocked(false)

        expect(inst.locked).to.equal(false)
        expect(inst.panel.title).to.equal('Preview outputsOOO.m')
        expect(contextUpdates).to.deep.equal([['matlab.previewIsLocked', false]])
    })

    test('locking an already locked preview leaves it locked', () => {
        const { panel, inst } = panelWithPreview(true)
        panel.setLocked(true)

        expect(inst.locked).to.equal(true)
        expect(contextUpdates).to.deep.equal([])
    })

    test('unlocking an already unlocked preview leaves it unlocked', () => {
        const { panel, inst } = panelWithPreview(false)
        panel.setLocked(false)

        expect(inst.locked).to.equal(false)
        expect(contextUpdates).to.deep.equal([])
    })

    test('toggling still flips the state each time', () => {
        const { panel, inst } = panelWithPreview(false)
        panel.toggleLock()
        expect(inst.locked).to.equal(true)
        panel.toggleLock()
        expect(inst.locked).to.equal(false)
    })

    test('does nothing when no preview is active', () => {
        const { panel, inst } = panelWithPreview(false)
        inst.panel.active = false
        panel.setLocked(true)

        expect(inst.locked).to.equal(false)
        expect(contextUpdates).to.deep.equal([])
    })
})

suite('livescriptpreview rendering', () => {
    // The page loads once; every render after is an `update` message. These
    // check that the preview always lands on the document's current text, and
    // that images are sent once, whatever order edits and messages come in.

    interface Sent { type: string, html?: string, blobs?: Record<string, string> }

    interface FakeDocument { version: number, text: unknown, uri: { scheme: string, path: string }, getText: () => unknown }

    let sent: Sent[] = []
    let renders = 0
    const window = vscodeMock.window as unknown as { activeColorTheme?: { kind: number } }
    let originalTheme: typeof window.activeColorTheme

    const PNG_A = 'data:image/png;base64,AAAA'
    const PNG_B = 'data:image/png;base64,BBBB'

    /** A live script whose single output is the image `uri`, plus `marker` as its text. */
    function script (marker: string, uri: string): string {
        return [
            `%[text] ${marker}`,
            'plot(1) %[output:aaaa0001]',
            '',
            '%[appendix]{"version":"1.0"}',
            '%---',
            '%[output:aaaa0001]',
            `%   data: {"dataType":"image","outputData":{"dataUri":"${uri}"}}`,
            '%---'
        ].join('\n')
    }

    function preview (text: string): { panel: Record<string, (...args: unknown[]) => unknown>, inst: Record<string, unknown>, doc: FakeDocument } {
        const doc: FakeDocument = {
            version: 1,
            text,
            uri: { scheme: 'file', path: '/scripts/a.m' },
            getText: () => { renders++; return doc.text }
        }
        const webview = {
            options: {} as { localResourceRoots?: Array<{ path: string }> },
            asWebviewUri: (uri: { path: string }) => ({ toString: () => `https://webview${uri.path}` }),
            postMessage: async (msg: Sent) => { sent.push(msg); return true }
        }
        const inst: Record<string, unknown> = {
            panel: { webview },
            document: doc,
            disposed: false,
            rendering: false,
            dirty: false,
            renderFailed: false,
            renderedFrom: undefined,
            latest: undefined,
            webviewReady: false,
            sentBlobs: new Set<string>()
        }
        const panel = panelWith(undefined) as unknown as Record<string, (...args: unknown[]) => unknown>
        return { panel, inst, doc }
    }

    const update = async (p: ReturnType<typeof preview>): Promise<void> => { await p.panel.updatePreview(p.inst) }
    const receive = (p: ReturnType<typeof preview>, msg: unknown): void => { p.panel.handleWebviewMessage(p.inst, msg) }
    const edit = (p: ReturnType<typeof preview>, text: string): void => { p.doc.text = text; p.doc.version++ }
    const updates = (): Sent[] => sent.filter(m => m.type === 'update')

    setup(() => {
        sent = []
        renders = 0
        originalTheme = window.activeColorTheme
        window.activeColorTheme = { kind: 1 }
    })

    teardown(() => {
        window.activeColorTheme = originalTheme
    })

    test('holds a render until the webview is ready, then sends it with its images', async () => {
        const p = preview(script('first', PNG_A))
        await update(p)
        expect(sent).to.deep.equal([])

        receive(p, { type: 'ready' })
        expect(updates().length).to.equal(1)
        expect(updates()[0].html).to.include('first')
        expect(Object.values(updates()[0].blobs ?? {})).to.deep.equal([PNG_A])
        expect(updates()[0].html).to.not.include('data:image')
    })

    test('announces a render to a ready webview before sending it', async () => {
        const p = preview(script('first', PNG_A))
        receive(p, { type: 'ready' })
        await update(p)
        expect(sent.map(m => m.type)).to.deep.equal(['rendering', 'update'])
    })

    test('does not send an image the webview already holds', async () => {
        const p = preview(script('first', PNG_A))
        receive(p, { type: 'ready' })
        await update(p)
        edit(p, script('second', PNG_A))
        await update(p)

        expect(updates()[1].html).to.include('second')
        expect(updates()[1].blobs).to.deep.equal({})
    })

    test('sends only the image that changed', async () => {
        const p = preview(script('first', PNG_A))
        receive(p, { type: 'ready' })
        await update(p)
        edit(p, script('first', PNG_B))
        await update(p)

        expect(Object.values(updates()[1].blobs ?? {})).to.deep.equal([PNG_B])
    })

    test('resends every image after the webview reloads', async () => {
        // A reloaded webview starts with an empty cache and says ready again.
        const p = preview(script('first', PNG_A))
        receive(p, { type: 'ready' })
        await update(p)
        receive(p, { type: 'ready' })

        expect(updates().length).to.equal(2)
        expect(Object.values(updates()[1].blobs ?? {})).to.deep.equal([PNG_A])
    })

    test('answers a request for images the webview lacks', async () => {
        const p = preview(script('first', PNG_A))
        receive(p, { type: 'ready' })
        await update(p)
        const [hash] = Object.keys(updates()[0].blobs ?? {})
        receive(p, { type: 'needBlobs', hashes: [hash, 'not-a-hash'] })

        expect(sent.at(-1)).to.deep.equal({ type: 'blobs', blobs: { [hash]: PNG_A } })
    })

    test('loads a relative markdown image from the script\'s folder, and allows only that folder', async () => {
        const p = preview([
            'markdowndisp(x) %[output:aaaa0001]',
            '',
            '%[appendix]{"version":"1.0"}',
            '%---',
            '%[output:aaaa0001]',
            '%   data: {"dataType":"markdown","outputData":{"content":"![demo](public/demo.gif)"}}',
            '%---'
        ].join('\n'))
        receive(p, { type: 'ready' })
        await update(p)

        // The mock's joinPath does not normalize, hence the literal `..`.
        expect(updates()[0].html).to.include('src="https://webview/scripts/a.m/../public/demo.gif"')
        const webview = (p.inst.panel as { webview: { options: { localResourceRoots?: Array<{ path: string }> } } }).webview
        expect(webview.options.localResourceRoots?.map(root => root.path)).to.deep.equal(['/ext/out', '/scripts/a.m/..'])
    })

    test('does not render a document that has not changed', async () => {
        const p = preview(script('first', PNG_A))
        receive(p, { type: 'ready' })
        await update(p)
        sent = []
        await update(p)

        expect(sent).to.deep.equal([])
        expect(renders).to.equal(1)
    })

    test('renders the latest text when edits arrive during a render', async () => {
        // The render reads the text after its awaits, so an edit made while it
        // waits is the one rendered, and the request it raised has nothing left to do.
        const p = preview(script('first', PNG_A))
        receive(p, { type: 'ready' })
        const inFlight = update(p)
        edit(p, script('second', PNG_A))
        const raised = update(p)
        edit(p, script('third', PNG_A))
        const raisedAgain = update(p)
        await Promise.all([inFlight, raised, raisedAgain])

        expect(updates().map(m => m.html?.includes('third'))).to.deep.equal([true])
        expect(renders).to.equal(1)
    })

    test('renders once more when an edit lands after the text was read', async () => {
        const p = preview(script('first', PNG_A))
        receive(p, { type: 'ready' })
        const inFlight = update(p)
        // Let the render get past its awaits and read the text.
        await new Promise(resolve => setTimeout(resolve, 5))
        edit(p, script('second', PNG_A))
        await update(p)
        await inFlight

        const htmls = updates().map(m => m.html ?? '')
        expect(htmls.at(-1)).to.include('second')
        expect(renders).to.equal(2)
    })

    test('clears the indicator when a render fails', async () => {
        // A non-string makes the renderer throw.
        const p = preview(script('first', PNG_A))
        p.doc.text = null
        receive(p, { type: 'ready' })
        const originalError = console.error
        const logged: unknown[] = []
        console.error = (...args: unknown[]) => { logged.push(args[0]) }
        try {
            await update(p)
        } finally {
            console.error = originalError
        }

        expect(sent.map(m => m.type)).to.deep.equal(['rendering', 'renderDone'])
        expect(logged).to.deep.equal(['Live Script Preview: rendering failed'])
    })

    test('clears the page\'s indicator when the first render failed before the webview was ready', async () => {
        const p = preview(script('first', PNG_A))
        p.doc.text = null
        const originalError = console.error
        console.error = () => undefined
        try {
            await update(p)
        } finally {
            console.error = originalError
        }
        receive(p, { type: 'ready' })

        expect(sent).to.deep.equal([{ type: 'renderDone' }])
    })

    test('lets an in-progress first render answer a ready webview itself', async () => {
        const p = preview(script('first', PNG_A))
        const inFlight = update(p)
        receive(p, { type: 'ready' })
        await inFlight

        expect(sent.map(m => m.type)).to.deep.equal(['update'])
    })

    test('sends nothing once the preview is disposed', async () => {
        const p = preview(script('first', PNG_A))
        receive(p, { type: 'ready' })
        const inFlight = update(p)
        p.inst.disposed = true
        await inFlight

        expect(updates()).to.deep.equal([])
    })
})

suite('livescriptpreview following the active editor', () => {
    interface FakeDocument { languageId: string, fileName: string, getText: () => string }
    interface FakeInstance { document: FakeDocument, locked: boolean, panel: { title: string } }

    const script = (fileName: string): FakeDocument =>
        ({ languageId: 'matlab', fileName, getText: () => '%[text] Hello' })

    function follow (shown: FakeDocument, active: FakeDocument): { inst: FakeInstance, updates: number } {
        const panel = panelWith(undefined) as unknown as {
            instances: FakeInstance[]
            updatePreview: () => Promise<void>
            followActiveEditor: (editor: { document: FakeDocument }) => void
        }
        const inst: FakeInstance = { document: shown, locked: false, panel: { title: '' } }
        panel.instances = [inst]
        let updates = 0
        panel.updatePreview = async () => { updates++ }
        panel.followActiveEditor({ document: active })
        return { inst, updates }
    }

    test('does not re-render when focus returns to the editor already shown', () => {
        // Clicking into the preview and back into the editor fires this event.
        const doc = script('/scripts/a.m')
        expect(follow(doc, doc).updates).to.equal(0)
    })

    test('renders a different live script when its editor becomes active', () => {
        const next = script('/scripts/b.m')
        const { inst, updates } = follow(script('/scripts/a.m'), next)
        expect(updates).to.equal(1)
        expect(inst.document).to.equal(next)
        expect(inst.panel.title).to.equal('Preview b.m')
    })
})

suite('livescriptpreview new preview column', () => {
    // The preview group is auto-locked, and VS Code answers `Beside` with a new
    // group when the side group is locked. A second preview must join the first.

    function columnFor (viewColumn: number, existingColumns: Array<number | undefined>): number {
        const panel = panelWith(undefined) as unknown as {
            instances: Array<{ panel: { viewColumn?: number } }>
            newPreviewColumn: (viewColumn: number) => number
        }
        panel.instances = existingColumns.map(viewColumn => ({ panel: { viewColumn } }))
        return panel.newPreviewColumn(viewColumn)
    }

    const { Active, Beside } = vscodeMock.ViewColumn

    test('opens to the side in the column of an existing preview', () => {
        expect(columnFor(Beside, [2])).to.equal(2)
    })

    test('prefers the most recently opened preview', () => {
        expect(columnFor(Beside, [2, 3])).to.equal(3)
    })

    test('skips a preview whose column is not known', () => {
        expect(columnFor(Beside, [2, undefined])).to.equal(2)
    })

    test('opens beside when there is no existing preview', () => {
        expect(columnFor(Beside, [])).to.equal(Beside)
    })

    test('leaves an Open Preview in the active column', () => {
        expect(columnFor(Active, [2])).to.equal(Active)
    })
})
