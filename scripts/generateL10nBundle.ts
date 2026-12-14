// Generates l10n/bundle.l10n.json from the strings in ./src.
//
// `npx @vscode/l10n-dev export` discovers files with glob, which returns them in
// filesystem traversal order. That order differs between platforms (e.g. Windows
// vs. Linux CI), and since the bundle's key order follows file order, the output
// was not reproducible. This script sorts the file list before extraction so the
// generated bundle is identical everywhere.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs'
import { extname, join, relative, resolve, sep } from 'path'
import { getL10nJson, type IScriptFile } from '@vscode/l10n-dev'

const SOURCE_DIR = './src'
const OUT_PATH = './l10n/bundle.l10n.json'
const EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx'])

function collectFiles (dir: string): string[] {
    const files: string[] = []
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        // Skip dotfiles/dot-directories, matching glob's default used by l10n-dev.
        if (entry.name.startsWith('.')) {
            continue
        }
        const fullPath = join(dir, entry.name)
        if (entry.isDirectory()) {
            files.push(...collectFiles(fullPath))
        } else if (entry.isFile() && EXTENSIONS.has(extname(entry.name))) {
            files.push(fullPath)
        }
    }
    return files
}

// Compare POSIX-style relative paths by code unit so ordering does not depend on
// platform path separators, filesystem case rules, or locale.
function toSortKey (filePath: string): string {
    return relative(SOURCE_DIR, filePath).split(sep).join('/')
}

async function main (): Promise<void> {
    const files = collectFiles(SOURCE_DIR)
        .map(file => ({ file, key: toSortKey(file) }))
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
        .map(({ file }) => file)

    const scriptFiles: IScriptFile[] = files.map(file => ({
        extension: extname(file),
        contents: readFileSync(resolve(file), 'utf8')
    }))

    const bundle = await getL10nJson(scriptFiles)
    console.log(`Extracted ${Object.keys(bundle).length} strings from ${files.length} files.`)

    mkdirSync(resolve('./l10n'), { recursive: true })
    // Match the formatting produced by `@vscode/l10n-dev export`.
    writeFileSync(resolve(OUT_PATH), JSON.stringify(bundle, undefined, 2))
    console.log(`Wrote ${OUT_PATH}`)
}

main().catch(err => {
    console.error(err)
    process.exit(1)
})
