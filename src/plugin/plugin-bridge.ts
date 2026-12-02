/**
 * Plugin bridge: mirrors the Session's state into the Mol* state tree.
 * Browser only, and the only module that drives the plugin.
 *
 * Commands are executed by the Session (the same code the tests run); the
 * bridge then diffs the session against what it last pushed and issues one
 * state-tree update. Per model the tree is
 *
 *   download -> cif -> trajectory -> model -> structure
 *     -> transform (superposition matrix)
 *          -> component "cartoon"        -> representation [-> overpaint] [-> transparency]
 *          -> component "ball-and-stick" -> representation [-> overpaint] [-> transparency]
 *          ...
 *
 * with one component per representation type, holding exactly the atoms the
 * session says are shown in that representation.
 */

import { Mat4, Vec3 } from 'molstar/lib/mol-math/linear-algebra';
import { InteractionsRepresentationProvider } from 'molstar/lib/mol-model-props/computed/representations/interactions';
import { InteractionTypeColorThemeProvider } from 'molstar/lib/mol-model-props/computed/themes/interaction-type';
import { Structure, StructureElement } from 'molstar/lib/mol-model/structure';
import { createStructureRepresentationParams } from 'molstar/lib/mol-plugin-state/helpers/structure-representation-params';
import { StateTransforms } from 'molstar/lib/mol-plugin-state/transforms';
import { PluginContext } from 'molstar/lib/mol-plugin/context';
import { Color } from 'molstar/lib/mol-util/color';
import { ColorLayer, CommandResult, ModelEntry, Session, TransparencyLayer, UploadResult } from '../executor/session';
import { lociSize, rcsbCifUrl } from '../executor/structure-executor';
import { parseCommand } from '../parser/command-parser';
import { Command, REPRESENTATIONS, Representation } from '../parser/types';
import { parseVisualSettings, VisualSettings, visualCanvasProps, visualSettingsForPreset, visualShading } from './visual-settings';

type Loci = StructureElement.Loci;
type StructureData = Awaited<ReturnType<PluginContext['builders']['data']['rawData']>>;

interface ModelNodes {
    /** Root of this model's subtree; deleting it removes everything. */
    dataRef: string;
    transformRef: string;
    prefix: string;
    /** What was last pushed to the plugin, compared by identity. */
    transform: Mat4;
    visible: Map<Representation, Loci>;
    colors: ColorLayer[];
    painted: Set<Representation>;
    /** Transparency layers last pushed per representation; a key exists only while its node does. */
    transparency: Map<Representation, TransparencyLayer[]>;
}

function matrixParams(m: Mat4) {
    return { transform: { name: 'matrix' as const, params: { data: Mat4.copy(Mat4(), m), transpose: false } } };
}

export class PluginBridge {
    readonly session: Session;
    private readonly nodes = new Map<Structure, ModelNodes>();
    private readonly bundles = new WeakMap<ColorLayer | TransparencyLayer, StructureElement.Bundle>();
    private uid = 0;
    private visualSettings = visualSettingsForPreset('default');
    private appliedVisualSettings = this.visualSettings;

    constructor(readonly plugin: PluginContext) {
        this.session = new Session(pdbId => this.load(pdbId));
    }

    getVisualSettings(): VisualSettings {
        return { ...this.visualSettings };
    }

    /** The UI serializes this with commands/uploads; newly added representations inherit it. */
    async setVisualSettings(value: unknown): Promise<void> {
        const settings = parseVisualSettings(value);
        this.visualSettings = settings;
        this.session.renderPreset = settings.preset;
        await this.sync();
    }

    /** Parse and execute command text, reporting each result as it completes. */
    async run(text: string, onResult?: (result: CommandResult) => void): Promise<CommandResult[]> {
        const results: CommandResult[] = [];
        for (const command of parseCommand(text)) {
            const result = await this.execute(command);
            results.push(result);
            onResult?.(result);
        }
        return results;
    }

    async execute(command: Command): Promise<CommandResult> {
        try {
            const result = await this.session.execute(command);
            if (command.kind === 'preset' && command.name) this.visualSettings = visualSettingsForPreset(command.name);
            await this.sync();
            this.applyFocus(result);
            if (command.kind === 'camera') {
                if (result.camera) this.setCamera(result.camera);
                else result.message = this.cameraStatement() ?? result.message;
            } else if (command.kind === 'link' && result.script) {
                // Finish with the current view, so the link opens as it looks now.
                const camera = this.cameraStatement();
                if (camera) result.script = result.message = `${result.script}; ${camera}`;
            }
            return result;
        } catch (e) {
            // Keep the scene consistent with the session even after a failure.
            await this.sync();
            throw e;
        }
    }

    // ---------------------------------------------------------- loading

    /** Parse local text in the browser, then superpose it onto the first loaded model. */
    async upload(file: Pick<File, 'name' | 'text'>): Promise<UploadResult> {
        const extension = file.name.split('.').pop()?.toLowerCase();
        const format = extension === 'cif' || extension === 'mmcif' ? 'mmcif'
            : extension === 'pdb' ? 'pdb' : extension === 'sdf' ? 'sdf' : undefined;
        if (!format) throw new Error('choose a CIF (.cif or .mmcif), PDB (.pdb), or SDF (.sdf) file');
        const text = await file.text();
        if (!text.trim()) throw new Error(`${file.name} is empty`);
        const data = await this.plugin.builders.data.rawData({ data: text, label: file.name });
        try {
            const structure = await this.loadData(data, format, file.name);
            const result = this.session.addUploadedStructure(file.name, structure);
            await this.sync();
            this.plugin.managers.camera.reset();
            return result;
        } catch (e) {
            // A rejected file must not leave an orphaned model in the state tree.
            await this.sync();
            throw e;
        }
    }

    /** The Session's loader: the plugin downloads and parses, and hands back its Structure. */
    private async load(pdbId: string): Promise<Structure> {
        const data = await this.plugin.builders.data.download({ url: rcsbCifUrl(pdbId), isBinary: false, label: pdbId });
        return this.loadData(data, 'mmcif', pdbId);
    }

    private async loadData(data: StructureData, format: 'mmcif' | 'pdb' | 'sdf', label: string): Promise<Structure> {
        const { plugin } = this;
        try {
            const trajectory = await plugin.builders.structure.parseTrajectory(data, format);
            const model = await plugin.builders.structure.createModel(trajectory);
            const structure = await plugin.builders.structure.createStructure(model, { name: 'model', params: {} });
            const source = structure.data;
            if (!source?.elementCount) throw new Error(`could not find any atoms in ${label}`);
            const transform = Mat4.identity();
            const transformed = await plugin.build().to(structure)
                .apply(StateTransforms.Model.TransformStructureConformation, matrixParams(transform))
                .commit();
            this.nodes.set(source, {
                dataRef: data.ref, transformRef: transformed.ref, prefix: `mv${++this.uid}`,
                transform, visible: new Map(), colors: [], painted: new Set(), transparency: new Map(),
            });
            return source;
        } catch (e) {
            await plugin.build().delete(data.ref).commit();
            throw e;
        }
    }

    // ------------------------------------------------------------- sync

    private representationParams(model: ModelEntry, repr: Representation) {
        const value = Color(model.baseColor);
        const typeParams = visualShading(this.visualSettings);
        const uniform = { color: 'uniform' as const, colorParams: { value }, typeParams };
        const byElement = {
            color: 'element-symbol' as const,
            colorParams: { carbonColor: { name: 'uniform' as const, params: { value, saturation: 0, lightness: 0 } } },
            typeParams,
        };
        const { plugin } = this;
        const s = model.structure;
        switch (repr) {
            case 'cartoon': return createStructureRepresentationParams(plugin, s, { type: 'cartoon', ...uniform });
            case 'ribbon': return createStructureRepresentationParams(plugin, s, { type: 'backbone', ...uniform });
            case 'surface': return createStructureRepresentationParams(plugin, s, { type: 'molecular-surface', ...uniform });
            case 'ball-and-stick': return createStructureRepresentationParams(plugin, s, { type: 'ball-and-stick', ...byElement });
            case 'spacefill': return createStructureRepresentationParams(plugin, s, { type: 'spacefill', ...byElement });
            // The detector Mol*'s focus mode uses. The component holds the atoms
            // of interest; includeParent lets it find partners in the rest of the
            // model, and 'full' draws every contact with at least one end in the
            // component.
            case 'interactions': return createStructureRepresentationParams(plugin, s, {
                type: InteractionsRepresentationProvider,
                color: InteractionTypeColorThemeProvider,
                typeParams: { ...typeParams, includeParent: true, parentDisplay: 'full' },
            });
        }
    }

    private bundle(layer: ColorLayer | TransparencyLayer): StructureElement.Bundle {
        let bundle = this.bundles.get(layer);
        if (!bundle) this.bundles.set(layer, bundle = StructureElement.Bundle.fromLoci(layer.loci));
        return bundle;
    }

    private paintLayers(model: ModelEntry) {
        return model.colors.map(layer => ({ bundle: this.bundle(layer), color: Color(layer.color), clear: false }));
    }

    private alphaLayers(layers: TransparencyLayer[]) {
        return layers.map(layer => ({ bundle: this.bundle(layer), value: layer.value }));
    }

    /** Push every difference between the session and the plugin in one state update. */
    private async sync(): Promise<void> {
        const { plugin, session } = this;
        const update = plugin.build();
        let dirty = false;
        const settingsChanged = this.appliedVisualSettings !== this.visualSettings;
        const shadingChanged = settingsChanged
            && JSON.stringify(visualShading(this.appliedVisualSettings)) !== JSON.stringify(visualShading(this.visualSettings));

        const live = new Set(session.models.map(m => m.structure));
        for (const [structure, n] of this.nodes) {
            if (live.has(structure)) continue;
            update.delete(n.dataRef);
            this.nodes.delete(structure);
            dirty = true;
        }

        for (const model of session.models) {
            const n = this.nodes.get(model.structure);
            if (!n) continue;

            if (n.transform !== model.transform) {
                update.to(n.transformRef).update(matrixParams(model.transform));
                n.transform = model.transform;
                dirty = true;
            }

            const colorsChanged = n.colors !== model.colors;
            n.colors = model.colors;

            for (const repr of REPRESENTATIONS) {
                const loci = model.visible.get(repr);
                const shown = loci !== undefined && lociSize(loci) > 0;
                const exists = n.visible.has(repr);
                const component = `${n.prefix}-${repr}`;
                const representation = `${component}-repr`;
                const paint = `${component}-paint`;
                const alpha = `${component}-alpha`;
                // Interaction lines keep their per-type colours; colour and
                // transparency commands address atoms, not contacts.
                const styled = repr !== 'interactions';

                if (!shown) {
                    if (exists) {
                        update.delete(component);
                        n.visible.delete(repr);
                        n.painted.delete(repr);
                        n.transparency.delete(repr);
                        dirty = true;
                    }
                    continue;
                }

                const type = { name: 'bundle' as const, params: StructureElement.Bundle.fromLoci(loci) };
                if (!exists) {
                    const r = update.to(n.transformRef)
                        .apply(StateTransforms.Model.StructureComponent, { type, label: repr }, { ref: component })
                        .apply(StateTransforms.Representation.StructureRepresentation3D,
                            this.representationParams(model, repr), { ref: representation });
                    if (styled && model.colors.length) {
                        r.apply(StateTransforms.Representation.OverpaintStructureRepresentation3DFromBundle,
                            { layers: this.paintLayers(model) }, { ref: paint });
                        n.painted.add(repr);
                    }
                    const alphaLayers = styled ? model.transparency.get(repr) ?? [] : [];
                    if (alphaLayers.length) {
                        r.apply(StateTransforms.Representation.TransparencyStructureRepresentation3DFromBundle,
                            { layers: this.alphaLayers(alphaLayers) }, { ref: alpha });
                        n.transparency.set(repr, alphaLayers);
                    }
                    n.visible.set(repr, loci);
                    dirty = true;
                    continue;
                }

                if (shadingChanged) {
                    update.to(representation).update(StateTransforms.Representation.StructureRepresentation3D, old => ({
                        ...old,
                        type: { ...old.type, params: { ...old.type.params, ...visualShading(this.visualSettings) } },
                    }));
                    dirty = true;
                }

                const wantAlpha = styled ? model.transparency.get(repr) ?? [] : [];
                const haveAlpha = n.transparency.get(repr);
                if (wantAlpha !== haveAlpha && (wantAlpha.length || haveAlpha)) {
                    if (!wantAlpha.length) {
                        update.delete(alpha);
                        n.transparency.delete(repr);
                    } else if (haveAlpha) {
                        update.to(alpha).update({ layers: this.alphaLayers(wantAlpha) });
                        n.transparency.set(repr, wantAlpha);
                    } else {
                        update.to(representation).apply(
                            StateTransforms.Representation.TransparencyStructureRepresentation3DFromBundle,
                            { layers: this.alphaLayers(wantAlpha) }, { ref: alpha });
                        n.transparency.set(repr, wantAlpha);
                    }
                    dirty = true;
                }

                if (n.visible.get(repr) !== loci) {
                    update.to(component).update(StateTransforms.Model.StructureComponent, old => ({ ...old, type }));
                    n.visible.set(repr, loci);
                    dirty = true;
                }
                if (colorsChanged && styled) {
                    const layers = this.paintLayers(model);
                    if (n.painted.has(repr)) {
                        update.to(paint).update({ layers });
                    } else {
                        update.to(representation).apply(
                            StateTransforms.Representation.OverpaintStructureRepresentation3DFromBundle,
                            { layers }, { ref: paint });
                        n.painted.add(repr);
                    }
                    dirty = true;
                }
            }
        }

        if (dirty) await update.commit();
        if (settingsChanged) {
            plugin.canvas3d?.setProps(visualCanvasProps(this.visualSettings));
            this.appliedVisualSettings = this.visualSettings;
        }
        this.markSelection();
        this.applyAnimation();
    }

    /**
     * Set the camera motion from the session. Applied after every command, so
     * the session stays the single owner of this setting.
     */
    private applyAnimation() {
        const canvas = this.plugin.canvas3d;
        if (!canvas) return;
        const want = this.session.animation;
        if (canvas.props.trackball.animate.name === want) return;
        const animate = want === 'rock' ? { name: 'rock' as const, params: { speed: 0.3, angle: 10, axis: Vec3.create(0, -1, 0) } }
            : want === 'spin' ? { name: 'spin' as const, params: { speed: 0.1, axis: Vec3.create(0, -1, 0) } }
                : { name: 'off' as const, params: {} };
        canvas.setProps({ trackball: { animate } });
    }

    // ------------------------------------------- selection mark, camera

    /** The structure as placed in the scene (after the superposition transform). */
    private sceneStructure(model: ModelEntry): Structure | undefined {
        const n = this.nodes.get(model.structure);
        return n && this.plugin.state.data.cells.get(n.transformRef)?.obj?.data;
    }

    private toScene(model: ModelEntry, loci: Loci): Loci | undefined {
        const s = this.sceneStructure(model);
        return s && StructureElement.Loci.remap(loci, s);
    }

    /** Outline the session's current selection in the viewport. */
    private markSelection() {
        const selects = this.plugin.managers.interactivity.lociSelects;
        selects.deselectAll();
        this.session.selection?.forEach((loci, model) => {
            const scene = lociSize(loci) ? this.toScene(model, loci) : undefined;
            if (scene) selects.select({ loci: scene }, false);
        });
    }

    /** The `camera ...` command that restores the current view. */
    cameraStatement(): string | undefined {
        const snapshot = this.plugin.canvas3d?.camera.getSnapshot();
        if (!snapshot) return undefined;
        const fmt = (v: ArrayLike<number>, digits: number) =>
            Array.from(v, x => String(+x.toFixed(digits))).join(',');
        const { position, target, up, radius } = snapshot;
        return `camera ${fmt(position, 2)} ${fmt(target, 2)} ${fmt(up, 4)} ${+radius.toFixed(2)}`;
    }

    private setCamera(view: number[]) {
        const [px, py, pz, tx, ty, tz, ux, uy, uz, radius] = view;
        this.plugin.managers.camera.setSnapshot({
            position: Vec3.create(px, py, pz), target: Vec3.create(tx, ty, tz), up: Vec3.create(ux, uy, uz), radius,
        }, 0);
    }

    private applyFocus(result: CommandResult) {
        const { camera } = this.plugin.managers;
        if (result.focus === 'all') {
            camera.reset();
        } else if (result.focus) {
            const targets: Loci[] = [];
            result.focus.forEach((loci, model) => {
                const scene = lociSize(loci) ? this.toScene(model, loci) : undefined;
                if (scene) targets.push(scene);
            });
            if (targets.length) camera.focusLoci(targets);
        }
    }
}

/** Execute one parsed command against the viewer. */
export function executeCommand(bridge: PluginBridge, command: Command): Promise<CommandResult> {
    return bridge.execute(command);
}
