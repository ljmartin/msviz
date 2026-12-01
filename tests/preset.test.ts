import { to_mmCIF } from 'molstar/lib/mol-model/structure/export/mmcif';
import { PluginContext } from 'molstar/lib/mol-plugin/context';
import { StateTransforms } from 'molstar/lib/mol-plugin-state/transforms';
import { describe, expect, it } from 'vitest';
import { parseCommand } from '../src/parser/command-parser';
import { RENDER_PRESETS } from '../src/parser/types';
import { PluginBridge } from '../src/plugin/plugin-bridge';
import { createTestSession, loadStructureFromString } from '../src/test-helpers/structure-loader';

describe('preset command', () => {
    it('lists styles without changing them and rejects invalid names or selections', () => {
        expect(parseCommand('preset')).toEqual([{ kind: 'preset' }]);
        for (const name of RENDER_PRESETS) {
            expect(parseCommand(`PRESET ${name.toUpperCase()}`)).toEqual([{ kind: 'preset', name }]);
        }
        for (const invalid of ['preset unknown', 'preset illustrative #1', 'preset toon studio']) {
            expect(() => parseCommand(invalid)).toThrow(/usage: preset/);
        }
    });

    it('replays the active style after closing all models without recording listing commands', async () => {
        const session = createTestSession();
        await session.run('preset illustrative; load 1CRN; close; load 1CRN; preset');
        const script = (await session.run('link'))[0].script!;
        expect(script).toBe('preset illustrative; load 1CRN');
        const replay = createTestSession();
        await replay.run(script);
        expect(replay.renderPreset).toBe('illustrative');
        await replay.run('preset default; close');
        expect((await replay.run('link'))[0].script).toBe('');
    });

    it('updates existing and future representations without altering scene edits, then restores lighting', async () => {
        const plugin = new PluginContext({ behaviors: [] });
        await plugin.init();
        try {
            const bridge = new PluginBridge(plugin);
            const cif = to_mmCIF('crambin', await loadStructureFromString('1CRN')) as string;
            const upload = () => bridge.upload({ name: 'crambin.cif', text: async () => cif });
            const first = (await upload()).model;
            await bridge.run('show sticks #1:1-5; color salmon #1:1-5; transparency 40 #1 cartoon; select #1:1-5');
            const colors = first.colors, visible = new Map(first.visible), transparency = first.transparency;
            const selection = bridge.session.selection, transform = first.transform;
            const representations = () => [...plugin.state.data.cells.values()]
                .filter(cell => cell.transform.transformer === StateTransforms.Representation.StructureRepresentation3D);
            const representationRefs = representations().map(cell => cell.transform.ref);
            const styleParams = () => representations().map(cell => cell.params!.values.type.params);

            await bridge.run('preset illustrative');
            expect(styleParams().every(p => p.ignoreLight && !p.celShaded)).toBe(true);
            expect(representations().map(cell => cell.transform.ref)).toEqual(representationRefs);
            expect(first.colors).toBe(colors);
            expect(first.visible).toEqual(visible);
            expect(first.transparency).toBe(transparency);
            expect(first.transform).toBe(transform);
            expect(bridge.session.selection).toBe(selection);
            expect([...plugin.state.data.cells.values()].some(cell =>
                cell.transform.transformer === StateTransforms.Representation.OverpaintStructureRepresentation3DFromBundle)).toBe(true);
            expect([...plugin.state.data.cells.values()].some(cell =>
                cell.transform.transformer === StateTransforms.Representation.TransparencyStructureRepresentation3DFromBundle)).toBe(true);

            const second = await upload();
            expect(second.alignment).toBeDefined();
            const alignedTransform = second.model.transform;
            await bridge.run('show spacefill #2:1-2');
            expect(styleParams().every(p => p.ignoreLight)).toBe(true);
            await bridge.run('preset toon');
            expect(styleParams().every(p => !p.ignoreLight && p.celShaded)).toBe(true);
            await bridge.run('preset studio; preset default');
            expect(styleParams().every(p => !p.ignoreLight && !p.celShaded)).toBe(true);
            expect(second.model.transform).toBe(alignedTransform);
            expect(bridge.session.models).toHaveLength(2);
            expect([...plugin.state.data.cells.values()].every(cell => cell.status === 'ok')).toBe(true);
        } finally {
            plugin.dispose();
        }
    });

    it('applies a preset chosen before the first upload', async () => {
        const plugin = new PluginContext({ behaviors: [] });
        await plugin.init();
        try {
            const bridge = new PluginBridge(plugin);
            await bridge.run('preset toon');
            const cif = to_mmCIF('crambin', await loadStructureFromString('1CRN')) as string;
            await bridge.upload({ name: 'crambin.cif', text: async () => cif });
            const representations = [...plugin.state.data.cells.values()]
                .filter(cell => cell.transform.transformer === StateTransforms.Representation.StructureRepresentation3D);
            expect(representations.length).toBeGreaterThan(0);
            expect(representations.every(cell => cell.params!.values.type.params.celShaded)).toBe(true);
        } finally {
            plugin.dispose();
        }
    });
});
