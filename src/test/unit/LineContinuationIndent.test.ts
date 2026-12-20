// Copyright 2026 The MathWorks, Inc.

import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { suite, test } from 'mocha';

interface OnEnterRule {
    beforeText: string
    afterText?: string
    previousLineText?: string
    action: { indent: string, appendText?: string }
}

const configPath = path.join(__dirname, '..', '..', '..', 'language-configuration.json');
const rules = (JSON.parse(fs.readFileSync(configPath, 'utf8')) as { onEnterRules: OnEnterRule[] }).onEnterRules;

// Mirrors how VS Code picks an onEnter rule: the first rule whose patterns all match wins.
function indentActionOnEnter (previousLine: string, beforeCursor: string, afterCursor = ''): string | undefined {
    const rule = rules.find(r =>
        new RegExp(r.beforeText).test(beforeCursor) &&
        (r.afterText === undefined || new RegExp(r.afterText).test(afterCursor)) &&
        (r.previousLineText === undefined || new RegExp(r.previousLineText).test(previousLine))
    );
    return rule?.action.indent;
}

suite('Language configuration line continuation indentation', () => {
    test('indents after a continuation even when auto-closed brackets follow the cursor', () => {
        assert.strictEqual(indentActionOnEnter('', 'x = foo(a, ...'), 'indent');
        assert.strictEqual(indentActionOnEnter('', 'x = foo(a, ...', ')'), 'indent');
        assert.strictEqual(indentActionOnEnter('', 'x = [a, {b, ...', '}]'), 'indent');
    });

    test('outdents after the last line of a continued statement', () => {
        assert.strictEqual(indentActionOnEnter('x = a + ...', '    b;'), 'outdent');
        assert.strictEqual(indentActionOnEnter('    c + ...', '    d;'), 'outdent');
    });

    test('keeps the indentation while the statement continues', () => {
        assert.strictEqual(indentActionOnEnter('x = a + ...', '    b + ...'), undefined);
    });

    test('does not outdent when the continued statement opens a block', () => {
        assert.strictEqual(indentActionOnEnter('if a && ...', '    b'), undefined);
        assert.strictEqual(indentActionOnEnter('function y = f(a, ...', '    b)'), undefined);
    });

    test('does not outdent after a comment line ending in an ellipsis', () => {
        assert.strictEqual(indentActionOnEnter('% see below ...', 'x = 1;'), undefined);
    });
});
