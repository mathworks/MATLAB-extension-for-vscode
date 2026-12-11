// Copyright 2026 The MathWorks, Inc.

// Unit tests for the tab-separated clipboard text. Literal copy promises that cells are
// copied exactly as shown, so most cases check that text is NOT changed; quoting is tested only where
// Excel would otherwise misalign the paste.

import { expect } from 'chai'
import { TsvSerializer, WORST_CASE_EOL_LENGTH, measureTsv, tsvField } from '../../variableviewer/copy/TsvSerializer'

suite('TsvSerializer', () => {
    suite('tsvField', () => {
        const unchanged: readonly string[] = ['64.9352', '1.0000e+10', '2x2 table', 'true', '', 'say "hi"', 'a,b', '  padded  ']
        for (const text of unchanged) {
            // Literal copy: anything Excel and editors read correctly is copied as shown
            test(`leaves ${JSON.stringify(text)} unchanged`, () => {
                expect(tsvField(text)).to.equal(text)
            })
        }

        test('quotes a tab, so the cell does not split into two columns in Excel', () => {
            expect(tsvField('a\tb')).to.equal('"a\tb"')
        })

        test('quotes a line feed, so the cell does not split into two rows', () => {
            expect(tsvField('a\nb')).to.equal('"a\nb"')
        })

        test('quotes a carriage return, which Excel also treats as a row break', () => {
            expect(tsvField('a\rb')).to.equal('"a\rb"')
        })

        test('quotes a leading quote, which Excel would otherwise strip as a quote character', () => {
            expect(tsvField('"quoted" text')).to.equal('"""quoted"" text"')
        })

        test('doubles quotes inside a field that needs quoting, so they survive the paste', () => {
            expect(tsvField('say "hi"\tnow')).to.equal('"say ""hi""\tnow"')
        })
    })

    suite('TsvSerializer', () => {
        test('joins cells with tabs and rows with the given line ending, with none after the last row', () => {
            const s = new TsvSerializer('\r\n')
            s.appendRows([['1', '2'], ['3', '4']])
            expect(s.finish()).to.equal('1\t2\r\n3\t4')
        })

        test('a single cell is just its text, so it pastes into an editor without a line break', () => {
            const s = new TsvSerializer('\n')
            s.appendRows([['0.5']])
            expect(s.finish()).to.equal('0.5')
        })

        test('bands appended separately join as one continuous text', () => {
            const s = new TsvSerializer('\n')
            s.appendRows([['1', '2']])
            s.appendRows([['3', '4'], ['5', '6']])
            expect(s.finish()).to.equal('1\t2\n3\t4\n5\t6')
        })

        test('an empty band adds nothing, not a stray line break', () => {
            const s = new TsvSerializer('\n')
            s.appendRows([['1']])
            s.appendRows([])
            s.appendRows([['2']])
            expect(s.finish()).to.equal('1\n2')
        })

        test('length tracks the text written, so the job can stop at the hard limit before joining', () => {
            const s = new TsvSerializer('\r\n')
            s.appendRows([['1', '2']])
            s.appendRows([['3', '"x']])
            expect(s.length).to.equal(s.finish().length)
        })
    })

    suite('measureTsv', () => {
        test('matches the serialized length exactly, so the 1 MB check on the instant path is exact', () => {
            const rows = [['1', 'a\tb'], ['"q', '']]
            const s = new TsvSerializer('\r\n')
            s.appendRows(rows)
            expect(measureTsv(rows, WORST_CASE_EOL_LENGTH)).to.equal(s.finish().length)
        })

        test('no rows measure zero', () => {
            expect(measureTsv([], WORST_CASE_EOL_LENGTH)).to.equal(0)
        })
    })
})
