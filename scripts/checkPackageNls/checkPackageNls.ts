// Verifies that package.json uses package.nls.json placeholders for localizable
// manifest strings, and that every placeholder has exactly one matching key in
// the base NLS file.

import { readFileSync } from 'fs';

const placeholderPattern = /^%([^%]+)%$/;
const embeddedPlaceholderPattern = /%([^%\n]+)%/g;

// Manifest paths that must contain a package.nls.json placeholder.
// Use dotted property names for object traversal, [] for each array element,
// and * for arbitrary manifest object keys such as configuration setting names.
const localizablePathPatterns = [
    'displayName',
    'description',
    'capabilities.untrustedWorkspaces.description',
    'contributes.commands[].title',
    'contributes.commands[].category',
    'contributes.debuggers[].label',
    'contributes.debuggers[].initialConfigurations[].name',
    'contributes.viewsWelcome[].contents',
    'contributes.submenus[].label',
    'contributes.configuration[].title',
    'contributes.configuration[].properties.*.description',
    'contributes.configuration[].properties.*.markdownDescription',
    'contributes.configuration[].properties.*.enumItemLabels[]',
    'contributes.configuration[].properties.*.enumDescriptions[]',
    'contributes.semanticTokenTypes[].description',
    'contributes.terminal.profiles[].title',
    'contributes.viewsContainers.activitybar[].title',
    'contributes.views.*[].name'
].map(parsePathPattern);

export type NLSFileReader = (filename: string) => unknown;

export function main (): void {
    let packageJson: unknown;

    try {
        packageJson = readJsonFile('package.json');
    } catch (error) {
        reportErrors([getErrorMessage(error)]);
        process.exit(1);
    }

    const errors = validatePackageNls(packageJson, readJsonFile);

    if (errors.length > 0) {
        reportErrors(errors);
        process.exit(1);
    }

    console.log('Package localization validation passed.');
}

export function validatePackageNls (
    packageJson: unknown,
    readNLSFile: NLSFileReader
): string[] {
    const errors: string[] = [];

    if (!isRecord(packageJson)) {
        errors.push('Invalid package.json: expected an object');
        return errors;
    }

    const placeholderUsages = new Map<string, string[]>();

    walk(packageJson, placeholderUsages, errors);

    const nls = readNLSRecordFile('package.nls.json', readNLSFile, errors);

    if (nls !== undefined) {
        validateNLSKeys('package.nls.json', nls, placeholderUsages, errors);
    }

    return errors;
}

function parsePathPattern (pattern: string): string[] {
    return pattern.split('.').flatMap(segment => {
        if (segment.endsWith('[]')) {
            return [segment.slice(0, -2), '[]'].filter(Boolean);
        }

        return segment;
    });
}

function isArrayIndex (segment: string): boolean {
    return /^\d+$/.test(segment);
}

function matchesPathPattern (
    path: string[],
    patternSegments: string[]
): boolean {
    if (path.length !== patternSegments.length) {
        return false;
    }

    return patternSegments.every((patternSegment, index) => {
        const pathSegment = path[index];

        if (pathSegment === undefined) {
            return false;
        }

        switch (patternSegment) {
            // [] matches any array index recorded by the package.json walker.
            case '[]':
                return isArrayIndex(pathSegment);
            // * matches any object key. This is useful for manifest maps like
            // contributes.configuration[].properties and contributes.views.
            case '*':
                return !isArrayIndex(pathSegment);
            default:
                return pathSegment === patternSegment;
        }
    });
}

function isLocalizablePath (path: string[]): boolean {
    return localizablePathPatterns.some(pattern => matchesPathPattern(path, pattern));
}

function formatPath (path: string[]): string {
    return path.reduce<string>((result, segment) => {
        if (isArrayIndex(segment)) {
            return `${result}[${segment}]`;
        }

        if (/^[A-Za-z_$][\w$]*$/.test(segment)) {
            return result.length > 0 ? `${result}.${segment}` : segment;
        }

        return `${result}[${JSON.stringify(segment)}]`;
    }, '');
}

function addPlaceholderUsage (
    placeholderUsages: Map<string, string[]>,
    key: string,
    path: string
): void {
    const usages = placeholderUsages.get(key);

    if (usages === undefined) {
        placeholderUsages.set(key, [path]);
        return;
    }

    // A single string can contain the same placeholder more than once. Store
    // each package.json path only once so missing-key output stays readable.
    if (!usages.includes(path)) {
        usages.push(path);
    }
}

function walk (
    value: unknown,
    placeholderUsages: Map<string, string[]>,
    errors: string[],
    path: string[] = []
): void {
    if (typeof value === 'string') {
        const formattedPath = formatPath(path);

        // Track every placeholder reference with its package.json path so a
        // missing NLS key can point back to the manifest field that needs it.
        for (const match of value.matchAll(embeddedPlaceholderPattern)) {
            addPlaceholderUsage(placeholderUsages, match[1], formattedPath);
        }

        // Localizable manifest fields must be a placeholder-only string. Other
        // package.json strings may still contain embedded placeholders.
        if (isLocalizablePath(path) && !placeholderPattern.test(value)) {
            errors.push(
                [
                    `Raw localizable string at ${formattedPath}: ${JSON.stringify(value)}`,
                    'Expected a package.nls.json placeholder like "%some.key%".'
                ].join('\n')
            );
        }

        return;
    }

    if (Array.isArray(value)) {
        value.forEach((item, index) => {
            walk(item, placeholderUsages, errors, [...path, String(index)]);
        });
        return;
    }

    if (value !== null && typeof value === 'object') {
        for (const [key, child] of Object.entries(
            value as Record<string, unknown>
        )) {
            walk(child, placeholderUsages, errors, [...path, key]);
        }
    }
}

function isRecord (value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRecordOfStrings (value: unknown): value is Record<string, string> {
    if (!isRecord(value)) {
        return false;
    }

    return Object.values(value).every(v => typeof v === 'string');
}

function getErrorMessage (error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function readJsonFile (filename: string): unknown {
    let contents: string;

    try {
        contents = readFileSync(filename, 'utf-8');
    } catch (error) {
        throw new Error(`Unable to read "${filename}": ${getErrorMessage(error)}`);
    }

    try {
        return JSON.parse(contents);
    } catch (error) {
        throw new Error(`Invalid JSON in "${filename}": ${getErrorMessage(error)}`);
    }
}

function readNLSRecordFile (
    filename: string,
    readNLSFile: NLSFileReader,
    errors: string[]
): Record<string, string> | undefined {
    let parsed: unknown;

    try {
        parsed = readNLSFile(filename);
    } catch (error) {
        errors.push(getErrorMessage(error));
        return undefined;
    }

    if (!isRecordOfStrings(parsed)) {
        errors.push(`Invalid NLS file "${filename}": expected Record<string, string>`);
        return undefined;
    }

    return parsed;
}

function validateNLSKeys (
    filename: string,
    nls: Record<string, string>,
    placeholderUsages: Map<string, string[]>,
    errors: string[]
): void {
    // A placeholder used in package.json must exist in package.nls.json.
    for (const [key, usages] of placeholderUsages) {
        if (!(key in nls)) {
            errors.push(
                [
                    `Missing ${filename} key: ${key}`,
                    ...usages.map(usage => `Referenced from package.json at ${usage}`)
                ].join('\n')
            );
        }
    }

    // An NLS key with no matching package.json placeholder is dead data, or
    // more commonly a typo in either package.json or the NLS file.
    for (const key of Object.keys(nls)) {
        if (!placeholderUsages.has(key)) {
            errors.push(
                [
                    `Unused ${filename} key: ${key}`,
                    `No package.json placeholder references %${key}%.`
                ].join('\n')
            );
        }
    }
}

function reportErrors (errors: string[]): void {
    console.error('Package localization validation failed:');

    for (const error of errors) {
        const [firstLine, ...detailLines] = error.split('\n');

        console.error(`  - ${firstLine}`);

        for (const detailLine of detailLines) {
            console.error(`    ${detailLine}`);
        }
    }
}
