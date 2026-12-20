// Copyright 2026 The MathWorks, Inc.

import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { suite, test } from 'mocha';

interface OnEnterRule {
    beforeText: string
    action: { appendText?: string }
}

const configPath = path.join(__dirname, '..', '..', '..', 'language-configuration.json');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { onEnterRules: OnEnterRule[] };
const commentRule = config.onEnterRules.find(rule => rule.action.appendText === '% ');
assert.ok(commentRule !== undefined, 'comment continuation rule not found');
const continuesComment = new RegExp(commentRule.beforeText);

suite('Language configuration comment continuation', () => {
    test('does not continue a comment for a percent sign inside a string', () => {
        const lines = [
            "fprintf('%s  |  Test.\\n', ...",
            'fprintf("%d items", ...',
            "disp('hello %d",
            "x = 'it''s 100% done';"
        ];
        for (const line of lines) {
            assert.strictEqual(continuesComment.test(line), false, line);
        }
    });

    test('continues line and trailing comments', () => {
        const lines = [
            '% a comment',
            '    % indented comment',
            'x = 1; % trailing comment',
            "y = a'; % after a transpose",
            "z = [a' b''] % after transposes",
            "s = {'a', \"b%\"}; % after strings"
        ];
        for (const line of lines) {
            assert.strictEqual(continuesComment.test(line), true, line);
        }
    });

    test('does not continue a block comment opener', () => {
        assert.strictEqual(continuesComment.test('%{'), false);
    });

    test('handles long unterminated strings quickly', () => {
        const start = Date.now();
        continuesComment.test("x = '" + "a''".repeat(5000) + 'b');
        continuesComment.test('y = ' + "a'".repeat(5000));
        assert.ok(Date.now() - start < 500);
    });
});
