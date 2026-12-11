// G11N requires target-language="en" on the English source XLIFF.
// @vscode/l10n-dev does not emit that attribute, so this script owns the full
// project-specific generation flow.
import { mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname, resolve } from 'path'
import { getL10nXlf, type l10nJsonFormat } from '@vscode/l10n-dev'

const PACKAGE_NLS_PATH = './package.nls.json'
const BUNDLE_L10N_PATH = './l10n/bundle.l10n.json'
const XLIFF_OUT_PATH = './loc/matlab-vscode.xliff'
const SOURCE_LANGUAGE = 'en'
const TARGET_LANGUAGE = 'en'

function main (): void {
    const l10nFileContents = new Map<string, l10nJsonFormat>([
        ['bundle', readJson(BUNDLE_L10N_PATH)],
        ['package', readJson(PACKAGE_NLS_PATH)]
    ])

    const xliff = addTargetLanguage(
        getL10nXlf(l10nFileContents, { sourceLanguage: SOURCE_LANGUAGE }),
        TARGET_LANGUAGE
    )

    mkdirSync(resolve(dirname(XLIFF_OUT_PATH)), { recursive: true })
    writeFileSync(resolve(XLIFF_OUT_PATH), xliff, 'utf8')
    console.log(`Wrote XLIFF file to: ${XLIFF_OUT_PATH}`)
}

function readJson (pathToRead: string): l10nJsonFormat {
    try {
        return JSON.parse(readFileSync(resolve(pathToRead), 'utf8')) as l10nJsonFormat
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        throw new Error(`Unable to read "${pathToRead}": ${message}`)
    }
}

function addTargetLanguage (xliff: string, targetLanguage: string): string {
    return xliff.replace(/<file\b([^>]*)>/g, (fileTag, attributes: string) => {
        if (/\btarget-language=/.test(attributes)) {
            return fileTag
        }

        if (/\bsource-language=(["'])en\1/.test(attributes)) {
            return fileTag.replace(/\bsource-language=(["'])en\1/, `$& target-language="${targetLanguage}"`)
        }

        return fileTag
    })
}

try {
    main()
} catch (error) {
    console.error(error)
    process.exit(1)
}
