// @vscode/l10n-dev has a CLI tool that handles this, but it only accepts .xlf files.
// G11N team hands us back .xliff files.
// This script uses their library API to do the same thing their CLI does, but with .xliff
import { readFileSync, writeFileSync, mkdirSync } from 'fs'
import { join, resolve } from 'path'
import { glob } from 'glob'
import { getL10nFilesFromXlf } from '@vscode/l10n-dev'

const XLIFF_FILE_PATTERN = './loc/matlab-vscode_*.xliff'
const L10N_OUT_DIR = './l10n'
const PACKAGE_NLS_OUT_DIR = '.'

async function main (): Promise<void> {
    const xliffFiles = glob.sync(XLIFF_FILE_PATTERN, { nodir: true })

    if (xliffFiles.length === 0) {
        console.log('No XLIFF files found.')
        return
    }

    mkdirSync(resolve(L10N_OUT_DIR), { recursive: true })

    let count = 0
    for (const xliffFile of xliffFiles) {
        const details = await getL10nFilesFromXlf(readFileSync(resolve(xliffFile), 'utf8'))
        count += details.length

        for (const detail of details) {
            const type = detail.name === 'package' ? 'nls' : 'l10n'
            const targetDir = detail.name === 'package' ? PACKAGE_NLS_OUT_DIR : L10N_OUT_DIR

            writeFileSync(
                resolve(join(targetDir, `${detail.name}.${type}.${detail.language}.json`)),
                JSON.stringify(detail.messages, undefined, 2)
            )
        }
    }

    console.log(`Imported ${xliffFiles.length} XLIFF file(s) into ${count} localization file(s).`)
}

main().catch(error => {
    console.error(error)
    process.exit(1)
})
