/**
 * Browser entry point: wires the command box to parseCommand and the plugin bridge.
 */

import { CommandResult, ModelEntry } from '../executor/session';
import { PluginBridge } from '../plugin/plugin-bridge';
import { createPlugin } from '../plugin/viewer-init';
import { parseVisualSettings, VisualSettings } from '../plugin/visual-settings';
import { createVisualControls } from './visual-controls';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const log = $('log');
const input = $<HTMLTextAreaElement>('cmd-input');
const hover = $('hover');
const modelList = $('models');
const uploadButton = $<HTMLButtonElement>('upload-button');
const fileInput = $<HTMLInputElement>('structure-file');
const uploadHint = $('upload-hint');
const logToggle = $<HTMLButtonElement>('log-toggle');

for (const [buttonId, panelId, label] of [
    ['upload-toggle', 'upload-bar', 'upload bar'],
    ['log-toggle', 'log', 'log'],
    ['visual-toggle', 'visual-panel', 'visual settings'],
]) {
    const button = $<HTMLButtonElement>(buttonId);
    const panel = $(panelId);
    button.addEventListener('click', () => {
        panel.hidden = !panel.hidden;
        button.setAttribute('aria-expanded', String(!panel.hidden));
        button.title = `${panel.hidden ? 'Show' : 'Hide'} ${label}`;
        button.setAttribute('aria-label', button.title);
        if (panel === log && !panel.hidden) {
            log.scrollTop = log.scrollHeight;
            button.classList.remove('has-error');
        }
    });
}

function print(text: string, kind: 'cmd' | 'out' | 'info' | 'err') {
    const line = document.createElement('div');
    line.className = kind;
    line.textContent = text;
    log.appendChild(line);
    log.scrollTop = log.scrollHeight;
    if (kind === 'err' && log.hidden) {
        logToggle.classList.add('has-error');
        logToggle.title = 'Show log (new error)';
        logToggle.setAttribute('aria-label', logToggle.title);
    }
}

function renderModels(models: readonly ModelEntry[]) {
    uploadHint.textContent = models.length
        ? `Next upload will superpose onto #${models[0].id} ${models[0].name}`
        : 'CIF, PDB or SDF · Files stay in your browser';
    modelList.replaceChildren(...models.map(m => {
        const li = document.createElement('li');
        li.textContent = `#${m.id} ${m.name}`;
        const swatch = document.createElement('span');
        swatch.className = 'swatch';
        swatch.style.background = '#' + m.baseColor.toString(16).padStart(6, '0');
        li.appendChild(swatch);
        return li;
    }));
}

/** A URL of this page that replays `script` on load. */
function shareUrl(script: string, settings: VisualSettings): string {
    // Keep the characters that are safe in a query string readable; # & + < > stay encoded.
    const query = encodeURIComponent(script)
        .replace(/%20/g, '+').replace(/%3A/g, ':').replace(/%2F/g, '/')
        .replace(/%3B/g, ';').replace(/%2C/g, ',').replace(/%40/g, '@');
    return `${location.origin}${location.pathname}?cmd=${query}&look=${encodeURIComponent(JSON.stringify(settings))}`;
}

async function report(result: CommandResult, settings: VisualSettings) {
    if (result.command.kind !== 'link' || !result.script) return print(result.message, 'out');
    const url = shareUrl(result.script, settings);
    print(url, 'out');
    try {
        await navigator.clipboard.writeText(url);
        print('copied to clipboard', 'info');
    } catch {
        // Clipboard access can be refused; the URL is in the log either way.
    }
}

function fitInput() {
    input.style.height = 'auto';
    input.style.height = `${input.scrollHeight}px`;
}

async function main() {
    const plugin = await createPlugin($('viewer'));
    const bridge = new PluginBridge(plugin);
    // Panel toggles and multiline input change the canvas size without a window resize.
    new ResizeObserver(() => plugin.handleResize()).observe($('viewer'));

    // Hover label: Mol* produces HTML; show it as plain text.
    plugin.behaviors.labels.highlight.subscribe(({ labels }) => {
        const scratch = document.createElement('div');
        scratch.innerHTML = labels.filter(l => typeof l === 'string').join(' | ');
        const text = scratch.textContent ?? '';
        hover.textContent = text;
        hover.hidden = !text;
    });

    const history: string[] = [];
    let cursor = 0;
    let draft = '';

    // Commands run one at a time in the order submitted. The input stays
    // enabled throughout, so it never loses keyboard focus.
    let queue: Promise<void> = Promise.resolve();
    let visualControls: ReturnType<typeof createVisualControls> | undefined;

    function enqueue(task: () => Promise<void>): Promise<void> {
        queue = queue.then(async () => {
            try {
                await task();
            } catch (e) {
                print(e instanceof Error ? e.message : String(e), 'err');
            } finally {
                renderModels(bridge.session.models);
                visualControls?.refresh();
            }
        });
        return queue;
    }

    function submit(text: string): Promise<void> {
        if (!text.trim()) return queue;
        history.push(text);
        cursor = history.length;
        input.value = '';
        fitInput();
        return enqueue(async () => {
            print(text, 'cmd');
            await bridge.run(text, r => void report(r, bridge.getVisualSettings()));
        });
    }

    visualControls = createVisualControls($('visual-panel'), bridge, enqueue);

    uploadButton.disabled = false;
    uploadButton.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
        const files = Array.from(fileInput.files ?? []);
        // Allow choosing the same file again (including after a failed parse).
        fileInput.value = '';
        if (!files.length) return;
        uploadButton.disabled = true;
        uploadButton.textContent = 'Uploading…';
        try {
            // Enqueue the whole selection before yielding, keeping file and command order stable.
            await Promise.all(files.map(file => enqueue(async () => {
                print(`Loading ${file.name}…`, 'info');
                const result = await bridge.upload(file);
                print(result.message, 'out');
                if (result.warning) print(result.warning, 'err');
            })));
        } finally {
            uploadButton.disabled = false;
            uploadButton.textContent = 'Upload structure';
        }
    });

    // Mol* listens for single-key shortcuts on the window (O rocks, I spins,
    // W/A/S/D move the camera). Keys used in the console must not reach it.
    for (const type of ['keydown', 'keyup', 'keypress'] as const) {
        $('console').addEventListener(type, e => e.stopPropagation());
    }

    // Capture before Mol*'s window shortcuts. Enter from the viewer recalls
    // the prompt without submitting a draft or activating another control.
    window.addEventListener('keydown', e => {
        if (e.defaultPrevented || e.key !== 'Enter' || e.isComposing || e.repeat
            || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
        const target = e.target;
        if (target instanceof Element && (target.closest('input, textarea, select, button, a[href], summary, [role="button"], [role="slider"]')
            || (target instanceof HTMLElement && target.isContentEditable))) return;
        e.preventDefault();
        e.stopPropagation();
        input.focus({ preventScroll: true });
    }, { capture: true });

    input.addEventListener('input', fitInput);
    input.addEventListener('keydown', e => {
        if (e.isComposing) return;
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            if (!e.repeat) void submit(input.value);
        } else if (e.key === 'ArrowUp' && !input.value.includes('\n') && cursor > 0) {
            e.preventDefault();
            if (cursor === history.length) draft = input.value;
            input.value = history[--cursor];
            fitInput();
        } else if (e.key === 'ArrowDown' && !input.value.includes('\n') && cursor < history.length) {
            e.preventDefault();
            cursor++;
            input.value = cursor === history.length ? draft : history[cursor];
            fitInput();
        }
    });

    // For poking at the session from the browser console.
    Object.assign(window, { molview: bridge });

    print('MolView ready. Enter from the viewer returns to the command box; Enter in the box runs a command. Shift+Enter adds a line, Up/Down recall history. Type "help".', 'info');
    input.focus();

    // ?cmd=... runs commands on start, e.g. /?cmd=load 4HHB; show surface /A
    const query = new URLSearchParams(location.search);
    const initial = query.get('cmd');
    // Explicit shared views take precedence over this browser's last experiment.
    if (!initial && !query.has('look')) await visualControls.restoreSaved();
    if (initial) await submit(initial);
    if (query.has('look')) await enqueue(async () => {
        await bridge.setVisualSettings(parseVisualSettings(JSON.parse(query.get('look')!)));
    });
}

main().catch(e => print(`startup failed: ${e instanceof Error ? e.message : e}`, 'err'));
