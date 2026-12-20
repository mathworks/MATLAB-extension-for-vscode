// Copyright 2026 The MathWorks, Inc.

import * as path from 'path';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import ExecutionCommandProvider from '../../commandwindow/ExecutionCommandProvider';
import { MVM } from '../../commandwindow/MVM';
import { Capability } from '../../commandwindow/MVMInterface';
import TerminalService from '../../commandwindow/TerminalService';
import LineRangeTree from '../../services/sections/model/LineRangeTree';
import { SectionModel } from '../../services/sections/model/SectionModel';

describe('ExecutionCommandProvider', () => {
    const text = '%% Section\nx = 1;';
    const range = { start: new vscode.Position(0, 0), end: new vscode.Position(1, 6) } as vscode.Range;
    const sectionRanges = [{ range, isExplicit: true }];

    afterEach(() => sinon.restore());

    async function runSection (fileName: string, isUntitled: boolean): Promise<sinon.SinonStub> {
        const uri = vscode.Uri.file(fileName);
        sinon.stub(vscode.window, 'activeTextEditor').value({
            document: { fileName, uri, isUntitled, languageId: 'matlab', getText: () => text },
            selection: { active: new vscode.Position(1, 0) }
        } as vscode.TextEditor);

        const mvm = sinon.createStubInstance(MVM);
        mvm.getReadyPromise.resolves();
        mvm.getMatlabRelease.returns('R2026b');
        const terminal = sinon.createStubInstance(TerminalService);
        terminal.openTerminalOrBringToFront.resolves();
        const sections = sinon.createStubInstance(SectionModel);
        sections.getSectionsForFile.withArgs(uri).returns({
            uri: uri.toString(),
            isDirty: false,
            sectionRanges,
            sectionsTree: new LineRangeTree(sectionRanges)
        });
        const { default: TelemetryLogger } = await import('../../services/telemetry/TelemetryLogger');
        const provider = new ExecutionCommandProvider(mvm, terminal, sinon.createStubInstance(TelemetryLogger));
        await provider.handleRunSection(sections);
        return mvm.feval;
    }

    it('passes the full path of a saved script so MATLAB can find its breakpoints', async () => {
        const filePath = path.resolve('scripts', 'probe.m');
        const feval = await runSection(filePath, false);

        sinon.assert.calledOnceWithExactly(feval, 'matlab.internal.editor.evaluateCode', 0,
            ['probe.m', filePath, text, 1, 2, -1, 'vscode', '', false, false, [[1, 2]]], true, [Capability.Debugging]);
    });

    it('keeps the document name for an untitled script', async () => {
        const feval = await runSection('Untitled-1', true);

        sinon.assert.calledOnceWithExactly(feval, 'matlab.internal.editor.evaluateCode', 0,
            ['Untitled-1', 'Untitled-1', text, 1, 2, -1, 'vscode', '', false, false, [[1, 2]]], true, [Capability.Debugging]);
    });
});
