import { PluginBridge } from '../plugin/plugin-bridge';
import { parseVisualSettings, VisualSettings, VISUAL_RANGES, visualSettingsForPreset } from '../plugin/visual-settings';
import { RENDER_PRESETS, RenderPreset } from '../parser/types';

const STORAGE_KEY = 'molview.visual-settings.v1';
type Enqueue = (task: () => Promise<void>) => Promise<void>;
type RangeKey = keyof typeof VISUAL_RANGES;

/** Small experimental workbench. Changes share the command queue, avoiding overlapping state updates. */
export function createVisualControls(panel: HTMLElement, bridge: PluginBridge, enqueue: Enqueue) {
    let draft = bridge.getVisualSettings();
    let revision = 0;
    let pending = 0;
    let frame = 0;
    const refreshers: (() => void)[] = [];

    panel.innerHTML = `
        <header><h2>Visual settings</h2><p>Live preview · all structures</p></header>
        <div class="visual-preset-row">
          <label for="visual-preset">Start from</label>
          <select id="visual-preset"></select>
          <button type="button" id="visual-reset">Reset</button>
        </div>
        <p id="visual-current" class="visual-note"></p>
        <div id="visual-groups"></div>
        <div class="visual-actions">
          <button type="button" id="visual-copy">Copy settings</button>
          <button type="button" id="visual-save">Download</button>
          <button type="button" id="visual-load">Load settings</button>
          <input id="visual-file" type="file" accept=".json,application/json" hidden>
        </div>
        <p id="visual-status" class="visual-note" role="status"></p>
        <details id="visual-json-details"><summary>Settings JSON</summary>
          <textarea id="visual-json" readonly rows="8" aria-label="Visual settings JSON" spellcheck="false"></textarea>
        </details>`;

    const get = <T extends HTMLElement>(id: string) => panel.querySelector<T>(`#${id}`)!;
    const preset = get<HTMLSelectElement>('visual-preset');
    const status = get('visual-status');
    const json = get<HTMLTextAreaElement>('visual-json');
    for (const name of RENDER_PRESETS) preset.add(new Option(name, name));

    function render() {
        for (const refresh of refreshers) refresh();
        preset.value = draft.preset;
        const custom = JSON.stringify(draft) !== JSON.stringify(visualSettingsForPreset(draft.preset));
        get('visual-current').textContent = custom ? `Custom · based on ${draft.preset}` : `${draft.preset} preset`;
        json.value = JSON.stringify(draft, null, 2);
    }

    function refresh() {
        // Don't replace a slider's newest value while an earlier render is finishing.
        if (pending || frame) return;
        draft = bridge.getVisualSettings();
        render();
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(draft)); } catch { /* Storage can be unavailable. */ }
    }

    function change<K extends keyof VisualSettings>(key: K, value: VisualSettings[K]) {
        draft = { ...draft, [key]: value };
        render();
        // At most one submission per animation frame; superseded queued frames are skipped.
        revision++;
        if (frame) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            const request = revision, settings = { ...draft };
            pending++;
            void enqueue(async () => {
                if (request !== revision) return;
                await bridge.setVisualSettings(settings);
            }).finally(() => { pending--; refresh(); });
        });
    }

    function cancelPending() {
        revision++;
        cancelAnimationFrame(frame);
        frame = 0;
    }

    async function reset(name: RenderPreset) {
        cancelPending();
        draft = visualSettingsForPreset(name);
        render();
        await enqueue(async () => {
            await bridge.run(`preset ${name}`);
            status.textContent = `Restored ${name}.`;
        });
        refresh();
    }
    preset.addEventListener('change', () => void reset(preset.value as RenderPreset));
    get('visual-reset').addEventListener('click', () => void reset(draft.preset));

    function group(title: string, open = false) {
        const details = document.createElement('details');
        details.open = open;
        const summary = document.createElement('summary');
        summary.textContent = title;
        details.append(summary);
        get('visual-groups').append(details);
        return details;
    }

    function row(parent: HTMLElement, key: string, label: string) {
        const el = document.createElement('div');
        el.className = 'visual-row';
        const text = document.createElement('label');
        text.textContent = label;
        text.htmlFor = `visual-${key}`;
        el.append(text);
        parent.append(el);
        return el;
    }

    function slider(parent: HTMLElement, key: RangeKey, label: string, enabled = () => true, hint?: string) {
        const el = row(parent, key, label);
        el.classList.add('visual-slider');
        if (hint) el.title = hint;
        const input = document.createElement('input');
        input.type = 'range'; input.id = `visual-${key}`;
        const [min, max, step] = VISUAL_RANGES[key];
        input.min = String(min); input.max = String(max); input.step = String(step);
        const output = document.createElement('output');
        output.htmlFor.add(input.id);
        el.append(output, input);
        input.addEventListener('input', () => change(key, input.valueAsNumber));
        refreshers.push(() => {
            input.value = String(draft[key]);
            input.disabled = !enabled();
            el.classList.toggle('is-disabled', input.disabled);
            output.value = key === 'occlusionRadius' ? `${Number((2 ** draft[key]).toFixed(1))} Å`
                : `${Number(draft[key].toFixed(2))}${key === 'lightAzimuth' || key === 'lightInclination' ? '°' : ''}`;
            input.setAttribute('aria-valuetext', output.value);
        });
    }

    function check(parent: HTMLElement, key: 'outline' | 'outlineTransparent' | 'occlusion' | 'fog' | 'shadows', label: string, enabled = () => true) {
        const el = row(parent, key, label);
        const input = document.createElement('input');
        input.type = 'checkbox'; input.id = `visual-${key}`;
        el.append(input);
        input.addEventListener('change', () => change(key, input.checked));
        refreshers.push(() => { input.checked = draft[key]; input.disabled = !enabled(); });
    }

    function select<K extends 'shading' | 'projection'>(parent: HTMLElement, key: K, label: string, options: [VisualSettings[K], string][]) {
        const el = row(parent, key, label);
        const input = document.createElement('select'); input.id = `visual-${key}`;
        for (const [value, text] of options) input.add(new Option(text, value));
        el.append(input);
        input.addEventListener('change', () => change(key, input.value as VisualSettings[K]));
        refreshers.push(() => { input.value = draft[key]; });
    }

    function color(parent: HTMLElement, key: 'backgroundColor' | 'outlineColor', label: string) {
        const el = row(parent, key, label);
        const input = document.createElement('input'); input.type = 'color'; input.id = `visual-${key}`;
        el.append(input);
        input.addEventListener('input', () => change(key, Number.parseInt(input.value.slice(1), 16)));
        refreshers.push(() => { input.value = `#${draft[key].toString(16).padStart(6, '0')}`; });
    }

    const appearance = group('Appearance', true);
    select(appearance, 'shading', 'Shading', [['smooth', 'Smooth'], ['flat', 'Flat / illustrative'], ['cel', 'Cel / toon']]);
    select(appearance, 'projection', 'Projection', [['perspective', 'Perspective'], ['orthographic', 'Orthographic']]);
    color(appearance, 'backgroundColor', 'Background');
    slider(appearance, 'celSteps', 'Shading bands', () => draft.shading === 'cel');

    const outlines = group('Outlines', true);
    check(outlines, 'outline', 'Enable outlines');
    slider(outlines, 'outlineScale', 'Thickness', () => draft.outline);
    slider(outlines, 'outlineThreshold', 'Depth threshold', () => draft.outline);
    color(outlines, 'outlineColor', 'Line colour');
    check(outlines, 'outlineTransparent', 'Include transparent objects', () => draft.outline);

    const depth = group('Depth shading', true);
    check(depth, 'occlusion', 'Ambient occlusion');
    slider(depth, 'occlusionRadius', 'Reach', () => draft.occlusion, 'Exponential scale: each step of 1 doubles the occlusion radius.');
    slider(depth, 'occlusionBias', 'Bias', () => draft.occlusion);
    slider(depth, 'occlusionBlur', 'Softness', () => draft.occlusion);
    slider(depth, 'occlusionSamples', 'Samples', () => draft.occlusion, 'More samples improve quality but can make rendering slower.');
    check(depth, 'shadows', 'Cast shadows');

    const light = group('Lighting & material');
    const note = document.createElement('p'); note.className = 'visual-note';
    note.textContent = 'Choose Smooth or Cel shading to use lights and materials.'; light.append(note);
    const lit = () => draft.shading !== 'flat';
    slider(light, 'ambientIntensity', 'Ambient light', lit);
    slider(light, 'lightIntensity', 'Main light', lit);
    slider(light, 'lightAzimuth', 'Light direction', lit);
    slider(light, 'lightInclination', 'Light inclination', lit);
    slider(light, 'fillIntensity', 'Fill light', lit);
    slider(light, 'exposure', 'Exposure');
    slider(light, 'roughness', 'Roughness', lit);
    slider(light, 'metalness', 'Metalness', lit);

    const fog = group('Fog');
    check(fog, 'fog', 'Enable fog');
    slider(fog, 'fogIntensity', 'Intensity', () => draft.fog);

    get('visual-copy').addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(json.value);
            status.textContent = 'Settings copied. Paste them into the chat to keep or refine this look.';
        } catch {
            get<HTMLDetailsElement>('visual-json-details').open = true;
            json.focus(); json.select();
            status.textContent = 'Copy the selected settings below.';
        }
    });
    get('visual-save').addEventListener('click', () => {
        const url = URL.createObjectURL(new Blob([json.value + '\n'], { type: 'application/json' }));
        const link = document.createElement('a');
        link.href = url; link.download = `molview-${draft.preset}-settings.json`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        status.textContent = 'Settings downloaded. Use Load settings to restore them.';
    });
    const file = get<HTMLInputElement>('visual-file');
    get('visual-load').addEventListener('click', () => file.click());
    file.addEventListener('change', async () => {
        const selected = file.files?.[0]; file.value = '';
        if (!selected) return;
        try {
            const settings = parseVisualSettings(JSON.parse(await selected.text()));
            cancelPending();
            await enqueue(async () => {
                await bridge.setVisualSettings(settings);
                status.textContent = `Loaded ${selected.name}.`;
            });
        } catch (e) { status.textContent = e instanceof Error ? e.message : String(e); }
    });

    // Keyboard and wheel interaction here belongs to the controls, not the 3D camera.
    for (const type of ['keydown', 'keyup', 'keypress', 'wheel', 'pointerdown'] as const) {
        panel.addEventListener(type, e => e.stopPropagation());
    }
    render();
    return {
        refresh,
        async restoreSaved() {
            try {
                const saved = localStorage.getItem(STORAGE_KEY);
                if (!saved) return;
                const settings = parseVisualSettings(JSON.parse(saved));
                await enqueue(async () => { await bridge.setVisualSettings(settings); });
                status.textContent = 'Restored your last settings.';
            } catch { status.textContent = 'Saved settings could not be restored. Choose a preset to start again.'; }
        },
    };
}
