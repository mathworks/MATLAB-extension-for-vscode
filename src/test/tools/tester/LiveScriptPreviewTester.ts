// Copyright 2026 The MathWorks, Inc.
import * as vet from 'vscode-extension-tester'
import { WebDriver, By } from 'selenium-webdriver'
import { VSCodeTester } from './VSCodeTester'

/**
 * LiveScriptPreviewTester
 * Drives the Live Script Preview webview in a running VS Code instance.
 *
 * Several previews can be open at once (a locked one beside the following one), so
 * content queries look across every preview frame rather than picking one. Text is
 * read with `textContent`, which, unlike WebDriver's `getText`, still sees a preview
 * whose tab is hidden; the panel retains its context when hidden.
 */
export class LiveScriptPreviewTester {
    private readonly vs: VSCodeTester
    private readonly driver: WebDriver

    /** @param vs The VS Code instance the previews are open in. */
    constructor (vs: VSCodeTester) {
        this.vs = vs
        this.driver = vet.VSBrowser.instance.driver
    }

    // ── Frame Switching ─────────────────────────────────────────

    /**
     * Run `fn` inside each preview frame in turn, most recently opened first,
     * until it returns something other than `undefined`. VS Code renders every
     * webview as a sibling iframe, so a preview is told apart by its `.document`
     * container rather than by where its frame sits.
     */
    private async inPreviewFrames<T> (fn: () => Promise<T | undefined>): Promise<T | undefined> {
        await this.driver.switchTo().defaultContent()
        try {
            const outer = await this.driver.findElements(By.css('iframe.webview'))
            for (let i = outer.length - 1; i >= 0; i--) {
                try {
                    await this.driver.switchTo().frame(outer[i])
                    const inner = await this.driver.findElements(By.id('active-frame'))
                    if (inner.length === 0) continue
                    await this.driver.switchTo().frame(inner[0])
                    if ((await this.driver.findElements(By.css('.document'))).length === 0) continue
                    const result = await fn()
                    if (result !== undefined) return result
                } catch {
                    // A frame that is being torn down or replaced; try the next one.
                } finally {
                    await this.driver.switchTo().defaultContent()
                }
            }
            return undefined
        } finally {
            await this.driver.switchTo().defaultContent()
        }
    }

    private async previewContains (text: string): Promise<boolean> {
        const found = await this.inPreviewFrames(async () => {
            const content = await this.driver.executeScript<string>(
                'return document.querySelector(".document").textContent')
            return content.includes(text) ? true : undefined
        })
        return found === true
    }

    private async previewHasElement (selector: string): Promise<boolean> {
        const found = await this.inPreviewFrames(async () =>
            (await this.driver.findElements(By.css(`.document ${selector}`))).length > 0 ? true : undefined)
        return found === true
    }

    // ── Content ─────────────────────────────────────────────────

    /** Assert that some preview's content contains `text`, polling until `timeout` ms. */
    async assertContains (text: string, message = '', timeout = 30000): Promise<void> {
        return await this.vs.poll(this.previewContains.bind(this, text), true,
            message !== '' ? message : `Expected a preview to contain "${text}"`, timeout)
    }

    /** Assert that no preview's content contains `text`, polling until `timeout` ms. */
    async assertNotContains (text: string, message = '', timeout = 30000): Promise<void> {
        return await this.vs.poll(this.previewContains.bind(this, text), false,
            message !== '' ? message : `Expected no preview to contain "${text}"`, timeout)
    }

    /** Assert that some preview's content has an element matching the CSS `selector`, polling until `timeout` ms. */
    async assertHasElement (selector: string, message = '', timeout = 30000): Promise<void> {
        return await this.vs.poll(this.previewHasElement.bind(this, selector), true,
            message !== '' ? message : `Expected a preview to contain an element matching "${selector}"`, timeout)
    }

    // ── Interaction ─────────────────────────────────────────────

    /** Click the first link whose text is `linkText`, in whichever preview shows it. */
    async clickLink (linkText: string): Promise<void> {
        let clicked = false
        await this.vs.poll(async () => {
            clicked = (await this.inPreviewFrames(async () => {
                const links = await this.driver.findElements(By.xpath(`//a[normalize-space(.)="${linkText}"]`))
                if (links.length === 0) return undefined
                await links[0].click()
                return true
            })) === true
            return clicked
        }, true, `Expected to click the "${linkText}" link in the preview`)
    }

    /**
     * Send keys to whatever has focus, after `TextEditor.setCursor` has put it in the editor.
     *
     * The page objects' `typeText`/`getText` look the editor's input up by an `inputarea`
     * locator that no longer matches in VS Code 1.99 (NoSuchElementError), whereas
     * `setCursor` goes through the command prompt and still works.
     */
    async typeIntoFocusedEditor (keys: string): Promise<void> {
        await this.driver.actions().sendKeys(keys).perform()
    }

    /** How far the preview showing `text` is scrolled, in pixels. */
    private async getScrollTop (text: string): Promise<number> {
        const top = await this.inPreviewFrames(async () => {
            const content = await this.driver.executeScript<string>(
                'return document.querySelector(".document").textContent')
            if (!content.includes(text)) return undefined
            return await this.driver.executeScript<number>('return document.scrollingElement.scrollTop')
        })
        return top ?? -1
    }

    /** Assert that the preview showing `text` scrolls further than `minScrollTop` pixels, polling until `timeout` ms. */
    async assertScrolledPast (text: string, minScrollTop: number, message = '', timeout = 30000): Promise<void> {
        return await this.vs.poll(async () => (await this.getScrollTop(text)) > minScrollTop, true,
            message !== '' ? message : `Expected the preview showing "${text}" to scroll past ${minScrollTop}px`, timeout)
    }

    // ── Tabs and Groups ─────────────────────────────────────────

    /** The index of the editor group showing a tab titled `title`, or -1. */
    async getGroupOfTab (title: string): Promise<number> {
        try {
            const groups = await new vet.EditorView().getEditorGroups()
            for (const [index, group] of groups.entries()) {
                if ((await group.getOpenEditorTitles()).includes(title)) return index
            }
        } catch {
            // Groups re-render while tabs open and close; the caller polls.
        }
        return -1
    }

    /** Assert that a tab titled `title` is open in any editor group, polling until `timeout` ms. */
    async assertTabOpen (title: string, message = '', timeout = 30000): Promise<void> {
        return await this.vs.poll(async () => (await this.getGroupOfTab(title)) >= 0, true,
            message !== '' ? message : `Expected a tab titled "${title}"`, timeout)
    }

    /** Assert that no tab titled `title` is open, polling until `timeout` ms. */
    async assertTabNotOpen (title: string, message = '', timeout = 30000): Promise<void> {
        return await this.vs.poll(async () => (await this.getGroupOfTab(title)) >= 0, false,
            message !== '' ? message : `Expected no tab titled "${title}"`, timeout)
    }

    /** Assert that the tab titled `title` is in editor group `groupIndex` (0 is the first), polling until `timeout` ms. */
    async assertTabInGroup (title: string, groupIndex: number, message = '', timeout = 30000): Promise<void> {
        return await this.vs.poll(this.getGroupOfTab.bind(this, title), groupIndex,
            message !== '' ? message : `Expected tab "${title}" in editor group ${groupIndex}`, timeout)
    }

    /** The number of open preview tabs, locked or following. */
    async countPreviewTabs (): Promise<number> {
        try {
            const titles = await new vet.EditorView().getOpenEditorTitles()
            return titles.filter(t => t.startsWith('Preview ') || t.startsWith('[Preview] ')).length
        } catch {
            return -1
        }
    }

    /** Assert that exactly `expected` preview tabs are open, polling until `timeout` ms. */
    async assertPreviewTabCount (expected: number, message = '', timeout = 30000): Promise<void> {
        return await this.vs.poll(this.countPreviewTabs.bind(this), expected,
            message !== '' ? message : `Expected ${expected} preview tab(s)`, timeout)
    }

    /**
     * Assert that no preview opens. Absence can't be polled for, as it holds from the
     * start, so this waits out the time an automatic open takes (well under a second
     * in the tests that expect one), then checks.
     */
    async assertNoPreviewOpens (message = '', settleMs = 5000): Promise<void> {
        await this.vs.pause(settleMs)
        return await this.vs.poll(this.countPreviewTabs.bind(this), 0,
            message !== '' ? message : 'Expected no preview to open', 1000)
    }

    /**
     * The title of the selected tab in the focused editor group, or undefined.
     *
     * Every group has a selected tab, so a tab being selected does not make it active; only
     * the focused group's `editor-group-container` carries the `active` class.
     */
    private async getActiveTabTitle (): Promise<string | undefined> {
        try {
            for (const group of await new vet.EditorView().getEditorGroups()) {
                if (!(await group.getAttribute('class')).split(/\s+/).includes('active')) continue
                return await (await group.getActiveTab())?.getTitle()
            }
        } catch {
            // Groups re-render while tabs open and close; the caller polls.
        }
        return undefined
    }

    /** The number of open editor tabs, across all groups, or -1 while they re-render. */
    private async countOpenTabs (): Promise<number> {
        try {
            return (await new vet.EditorView().getOpenEditorTitles()).length
        } catch {
            return -1
        }
    }

    /**
     * Make the tab titled `title` active, wherever it is, and wait until it is.
     *
     * The click is repeated until it takes: right after a title bar button is clicked, the
     * next click on a tab can leave focus where it was. Selecting a tab twice does no harm.
     */
    async focusTab (title: string): Promise<void> {
        await this.vs.poll(async () => {
            if ((await this.getActiveTabTitle()) === title) return true
            try {
                const groupIndex = await this.getGroupOfTab(title)
                await new vet.EditorView().openEditor(title, groupIndex >= 0 ? groupIndex : undefined)
            } catch {
                // Tabs re-render while focus moves; the poll retries.
            }
            return (await this.getActiveTabTitle()) === title
        }, true, `Expected tab "${title}" to become active`)
    }

    /**
     * Click the editor title bar button `actionTitle` in the group showing the tab titled
     * `tabTitle`, once that button is shown.
     *
     * Use this rather than `executeCommand` for a command that acts on the focused preview.
     * While a webview is open, the page objects open the command palette by sending F1 to the
     * first group's selected tab, which moves focus out of the preview before the command runs.
     */
    async clickEditorAction (tabTitle: string, actionTitle: string): Promise<void> {
        await this.vs.poll(async () => {
            try {
                const groupIndex = await this.getGroupOfTab(tabTitle)
                if (groupIndex < 0) return false
                const action = await new vet.EditorView().getAction(
                    async a => (await a.getTitle()).startsWith(actionTitle), groupIndex)
                if (action == null) return false
                await action.click()
                return true
            } catch {
                // The title bar re-renders as focus and context keys change; the poll retries.
                return false
            }
        }, true, `Expected to click "${actionTitle}" in the title bar beside tab "${tabTitle}"`)
    }

    /** Close the tab titled `title`, wherever it is, and wait until it is gone. */
    async closeTab (title: string): Promise<void> {
        const groupIndex = await this.getGroupOfTab(title)
        await new vet.EditorView().closeEditor(title, groupIndex >= 0 ? groupIndex : undefined)
        await this.assertTabNotOpen(title, `Expected tab "${title}" to close`)
    }

    /** Close every editor tab, previews included, and wait until none is left. */
    async closeAllEditorTabs (): Promise<void> {
        await new vet.EditorView().closeAllEditors()
        await this.vs.poll(this.countOpenTabs.bind(this), 0, 'Expected every editor tab to close')
    }
}
