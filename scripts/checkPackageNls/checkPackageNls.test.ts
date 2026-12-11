import * as assert from 'assert';
import { suite, test } from 'mocha';
import { validatePackageNls } from './checkPackageNls';

function makePackageJson (
    overrides: Record<string, unknown> = {}
): Record<string, unknown> {
    return {
        displayName: '%displayName%',
        description: '%description%',
        contributes: {
            commands: [
                {
                    command: 'matlab.runFile',
                    title: '%matlab.runFile.title%'
                }
            ]
        },
        ...overrides
    };
}

function makePackageNls (
    overrides: Record<string, unknown> = {}
): Record<string, unknown> {
    return {
        displayName: 'MATLAB',
        description: 'Edit MATLAB code with syntax highlighting, linting, navigation support, and more',
        'matlab.runFile.title': 'MATLAB: Run File',
        ...overrides
    };
}

function makeNLSReader (
    files: Record<string, unknown>
): (filename: string) => unknown {
    return filename => {
        if (!Object.prototype.hasOwnProperty.call(files, filename)) {
            throw new Error(`Unable to read "${filename}": file not found`);
        }

        return files[filename];
    };
}

function hasErrorContaining (errors: string[], ...parts: string[]): boolean {
    return errors.some(error => parts.every(part => error.includes(part)));
}

suite('checkPackageNls', () => {
    test('passes when package placeholders match package.nls.json keys', () => {
        const errors = validatePackageNls(
            makePackageJson(),
            makeNLSReader({
                'package.nls.json': makePackageNls()
            })
        );

        assert.deepStrictEqual(errors, []);
    });

    test('reports missing NLS keys with package.json reference paths', () => {
        const errors = validatePackageNls(
            makePackageJson(),
            makeNLSReader({
                'package.nls.json': {}
            })
        );

        assert.ok(
            hasErrorContaining(
                errors,
                'Missing package.nls.json key: matlab.runFile.title',
                'Referenced from package.json at contributes.commands[0].title'
            )
        );
    });

    test('reports unused NLS keys with placeholder reference guidance', () => {
        const errors = validatePackageNls(
            makePackageJson(),
            makeNLSReader({
                'package.nls.json': makePackageNls({
                    'matlab.runFile.titel': 'MATLAB: Run File'
                })
            })
        );

        assert.ok(
            hasErrorContaining(
                errors,
                'Unused package.nls.json key: matlab.runFile.titel',
                'No package.json placeholder references %matlab.runFile.titel%.'
            )
        );
    });

    test('reports raw localizable package.json strings with placeholder guidance', () => {
        const errors = validatePackageNls(
            makePackageJson({
                contributes: {
                    commands: [
                        {
                            command: 'matlab.runFile',
                            title: 'MATLAB: Run File'
                        }
                    ]
                }
            }),
            makeNLSReader({
                'package.nls.json': {}
            })
        );

        assert.ok(
            hasErrorContaining(
                errors,
                'Raw localizable string at contributes.commands[0].title: "MATLAB: Run File"',
                'Expected a package.nls.json placeholder like "%some.key%".'
            )
        );
    });

    test('ignores locale-specific NLS files', () => {
        const errors = validatePackageNls(
            makePackageJson(),
            makeNLSReader({
                'package.nls.json': makePackageNls(),
                'package.nls.ja.json': {
                    'matlab.runFile.title': 'MATLAB: Run File'
                }
            })
        );

        assert.deepStrictEqual(errors, []);
    });

    test('reports invalid NLS file shapes', () => {
        const errors = validatePackageNls(
            makePackageJson(),
            makeNLSReader({
                'package.nls.json': {
                    'matlab.runFile.title': 42
                }
            })
        );

        assert.ok(
            hasErrorContaining(
                errors,
                'Invalid NLS file "package.nls.json": expected Record<string, string>'
            )
        );
    });
});
