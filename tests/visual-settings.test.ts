import { to_mmCIF } from 'molstar/lib/mol-model/structure/export/mmcif';
import { PluginContext } from 'molstar/lib/mol-plugin/context';
import { StateTransforms } from 'molstar/lib/mol-plugin-state/transforms';
import { describe, expect, it } from 'vitest';
import { RENDER_PRESETS } from '../src/parser/types';
import { PluginBridge } from '../src/plugin/plugin-bridge';
import { parseVisualSettings, visualSettingsForPreset } from '../src/plugin/visual-settings';
import { loadStructureFromString } from '../src/test-helpers/structure-loader';

describe('visual settings workbench', () => {
    it('round-trips downloadable settings and rejects malformed imports', () => {
        for (const preset of RENDER_PRESETS) {
            const settings = { ...visualSettingsForPreset(preset), roughness: 0.35, outlineThreshold: 0.61, lightAzimuth: 215 };
            expect(parseVisualSettings(JSON.parse(JSON.stringify(settings)))).toEqual(settings);
            expect(parseVisualSettings({ ...settings, unrelated: 'discard me' })).toEqual(settings);
        }
        const settings = visualSettingsForPreset('illustrative');
        for (const invalid of [null, [], {}, { ...settings, version: 2 }, { ...settings, shading: ['flat'] },
            { ...settings, outlineColor: -1 }, { ...settings, outlineScale: 99 }, { ...settings, occlusionBlur: 14 },
            { ...settings, ambientIntensity: NaN }, { ...settings, exposure: '1' }]) {
            expect(() => parseVisualSettings(invalid)).toThrow();
        }
    });

    it('keeps custom shading on uploads and commands, and resets it even when reselecting the same preset', async () => {
        const plugin = new PluginContext({ behaviors: [] });
        await plugin.init();
        try {
            const bridge = new PluginBridge(plugin);
            const settings = { ...visualSettingsForPreset('default'), shading: 'cel' as const, roughness: 0.3, metalness: 0.5 };
            await bridge.setVisualSettings(settings);
            const cif = to_mmCIF('crambin', await loadStructureFromString('1CRN')) as string;
            const upload = () => bridge.upload({ name: 'crambin.cif', text: async () => cif });
            const first = (await upload()).model;
            await bridge.run('color salmon #1; select #1:1-5; show spacefill #1:1-5; transparency 40 #1 cartoon');
            const selection = bridge.session.selection, colors = first.colors, transparency = first.transparency;
            const second = await upload();
            const alignedTransform = second.model.transform;
            const representations = () => [...plugin.state.data.cells.values()]
                .filter(cell => cell.transform.transformer === StateTransforms.Representation.StructureRepresentation3D);
            expect(representations().length).toBeGreaterThan(0);
            expect(representations().every(cell => {
                const p = cell.params!.values.type.params;
                return p.celShaded && p.material.roughness === 0.3 && p.material.metalness === 0.5;
            })).toBe(true);

            // Moving a light/outline slider must not rebuild molecular geometry.
            const transforms = representations().map(cell => cell.transform);
            await bridge.setVisualSettings({ ...settings, exposure: 1.5, outlineScale: 3 });
            representations().forEach((cell, i) => expect(cell.transform).toBe(transforms[i]));
            expect(bridge.session.selection).toBe(selection);
            expect(first.colors).toBe(colors);
            expect(first.transparency).toBe(transparency);
            expect(second.model.transform).toBe(alignedTransform);

            await bridge.run('preset default');
            expect(bridge.getVisualSettings()).toEqual(visualSettingsForPreset('default'));
            expect(representations().every(cell => {
                const p = cell.params!.values.type.params;
                return !p.celShaded && !p.ignoreLight && p.material.roughness === 1 && p.material.metalness === 0;
            })).toBe(true);
            const restored = bridge.getVisualSettings();
            await expect(bridge.setVisualSettings({ ...settings, outlineScale: -1 })).rejects.toThrow();
            expect(bridge.getVisualSettings()).toEqual(restored);
            expect([...plugin.state.data.cells.values()].every(cell => cell.status === 'ok')).toBe(true);
        } finally {
            plugin.dispose();
        }
    });
});
