import { Mat4, Vec3 } from 'molstar/lib/mol-math/linear-algebra';
import { to_mmCIF } from 'molstar/lib/mol-model/structure/export/mmcif';
import { PluginContext } from 'molstar/lib/mol-plugin/context';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { allLoci, lociPositions, lociSize } from '../src/executor/structure-executor';
import { PluginBridge } from '../src/plugin/plugin-bridge';

const points = [[0, 0, 0], [3.8, 0, 0], [6, 3, 0], [5, 5, 3]];
const moved = ([x, y, z]: number[]) => [-y + 20, x - 10, z + 7];
const coordinates = (p: number[], width: number, digits: number) => p.map(x => x.toFixed(digits).padStart(width)).join('');

function pdb(transform = (p: number[]) => p): string {
    return points.map((p, i) =>
        `ATOM  ${String(i + 1).padStart(5)}  CA  ${['ALA', 'GLY', 'SER', 'LEU'][i]} A${String(i + 1).padStart(4)}    ` +
        `${coordinates(transform(p), 8, 3)}  1.00 20.00           C  `).join('\n') + '\nTER\nEND\n';
}

function sdf(transform = (p: number[]) => p, hydrogen = false, symbols = ['C', 'C', 'O', 'N']): string {
    const atoms = hydrogen ? [...points, [0, -1, 0]] : points;
    const elements = hydrogen ? [...symbols, 'H'] : symbols;
    return `Molecule\n  MolView\n\n${String(atoms.length).padStart(3)}${String(atoms.length - 1).padStart(3)}  0  0  0  0            999 V2000\n` +
        atoms.map((p, i) => `${coordinates(transform(p), 10, 4)} ${elements[i].padEnd(3)} 0  0  0  0  0  0  0  0  0  0  0  0`).join('\n') + '\n' +
        atoms.slice(1).map((_, i) => `${String(i + 1).padStart(3)}${String(i + 2).padStart(3)}  1  0  0  0  0`).join('\n') + '\nM  END\n$$$$\n';
}

const file = (name: string, text: string) => ({ name, text: async () => text });

describe('local uploads through the Mol* bridge', () => {
    let plugin: PluginContext;
    let bridge: PluginBridge;
    beforeEach(async () => {
        plugin = new PluginContext({ behaviors: [] });
        await plugin.init();
        bridge = new PluginBridge(plugin);
    });
    afterEach(() => plugin.dispose());

    it('loads PDB and CIF, superposes the second polymer and updates its rendered transform', async () => {
        const first = await bridge.upload(file('reference.PDB', pdb()));
        expect(first.model.structure.elementCount).toBe(4);
        expect(first.alignment).toBeUndefined();
        expect(lociSize(first.model.visible.get('cartoon')!)).toBe(4);

        const second = await bridge.upload(file('mobile.pdb', pdb(moved)));
        expect(second.warning).toBeUndefined();
        expect(second.alignment?.method).toBe('sequence');
        expect(second.alignment?.rmsd).toBeLessThan(0.001);
        expect(second.model.baseColor).not.toBe(first.model.baseColor);
        const a = lociPositions(allLoci(first.model.structure));
        const b = lociPositions(allLoci(second.model.structure), second.model.transform);
        a.forEach((v, i) => expect(b[i]).toBeCloseTo(v, 3));
        const rendered = [...plugin.state.data.cells.values()].find(cell =>
            cell.transform.transformer.id.endsWith('transform-structure-conformation') &&
            cell.obj?.data.models?.[0] === second.model.structure.models[0]);
        expect(rendered).toBeDefined();
        const renderedPoints = lociPositions(allLoci(rendered!.obj!.data));
        a.forEach((v, i) => expect(renderedPoints[i]).toBeCloseTo(v, 3));

        const cif = to_mmCIF('reference', first.model.structure) as string;
        const third = await bridge.upload(file('third.mmcif', cif));
        expect(third.alignment?.reference).toBe(first.model);
        expect(third.alignment?.rmsd).toBeLessThan(0.001);
        expect(bridge.session.models).toHaveLength(3);
    });

    it('fits SDF heavy atoms even with extra hydrogens, composing with the reference placement', async () => {
        const first = await bridge.upload(file('molecule.sdf', sdf()));
        first.model.transform = Mat4.fromTranslation(Mat4(), Vec3.create(4, 5, 6));
        const second = await bridge.upload(file('molecule.sdf', sdf(moved, true)));
        expect(second.model.name).toBe('molecule.sdf (2)');
        expect(second.alignment?.method).toBe('superpose');
        expect(second.alignment?.alignedLength).toBe(4);
        expect(second.alignment?.rmsd).toBeLessThan(0.001);
        const a = lociPositions(allLoci(first.model.structure), first.model.transform);
        const b = lociPositions(allLoci(second.model.structure), second.model.transform);
        a.forEach((v, i) => expect(b[i]).toBeCloseTo(v, 3));
        expect(lociSize(second.model.visible.get('ball-and-stick')!)).toBe(5);
        expect((await bridge.run('select #2; color gold #2; hide #1; close #1'))[0].atomCount).toBe(5);
        const third = await bridge.upload(file('third.sdf', sdf()));
        expect(third.alignment?.reference).toBe(second.model);
    });

    it('keeps an incompatible upload visible and reports why it was not aligned', async () => {
        await bridge.upload(file('reference.sdf', sdf()));
        const incompatible = await bridge.upload(file('different.sdf', sdf(moved, false, ['N', 'C', 'O', 'C'])));
        expect(incompatible.warning).toMatch(/matching elements/);
        expect(Mat4.isIdentity(incompatible.model.transform)).toBe(true);
        expect(lociSize(incompatible.model.visible.get('ball-and-stick')!)).toBe(4);
        const protein = await bridge.upload(file('protein.pdb', pdb()));
        expect(protein.warning).toMatch(/polymer chain/);
        expect(bridge.session.models).toHaveLength(3);
    });

    it('rejects empty, unsupported and malformed files without leaving state behind, then recovers', async () => {
        const cells = plugin.state.data.cells.size;
        for (const [name, text] of [['empty.pdb', '  '], ['file.txt', pdb()], ['bad.cif', 'not a cif'], ['bad.pdb', 'not a pdb'], ['bad.sdf', 'not an sdf']]) {
            await expect(bridge.upload(file(name, text))).rejects.toThrow();
            expect(bridge.session.models).toHaveLength(0);
            expect(plugin.state.data.cells.size).toBe(cells);
        }
        expect((await bridge.upload(file('valid.sdf', sdf()))).model.id).toBe(1);
        await bridge.run('close');
        expect(plugin.state.data.cells.size).toBe(cells);
    });

    it('does not produce broken links or fetch SIFTS for local files', async () => {
        await bridge.upload(file('first.pdb', pdb()));
        await bridge.upload(file('second.pdb', pdb(moved)));
        await expect(bridge.run('link')).rejects.toThrow(/local uploads/);
        await expect(bridge.run('align #2 to #1 method=sifts')).rejects.toThrow(/loaded from RCSB/);
        await bridge.run('close #2');
        await expect(bridge.run('link')).rejects.toThrow(/local uploads/);
        await bridge.run('close');
        expect((await bridge.run('link'))[0].script).toBe('');
    });
});
