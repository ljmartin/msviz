import { DefaultCanvas3DParams, PartialCanvas3DProps } from 'molstar/lib/mol-canvas3d/canvas3d';
import { Color } from 'molstar/lib/mol-util/color';
import { RenderPreset, RENDER_PRESETS } from '../parser/types';
import { presetCanvasProps, presetShading } from './render-presets';

/** Portable appearance settings only; no coordinates or structure data. */
export interface VisualSettings {
    version: 1;
    preset: RenderPreset;
    shading: 'smooth' | 'flat' | 'cel';
    projection: 'perspective' | 'orthographic';
    backgroundColor: number;
    outline: boolean;
    outlineScale: number;
    outlineThreshold: number;
    outlineColor: number;
    outlineTransparent: boolean;
    occlusion: boolean;
    occlusionRadius: number;
    occlusionBias: number;
    occlusionBlur: number;
    occlusionSamples: number;
    ambientIntensity: number;
    lightIntensity: number;
    lightInclination: number;
    lightAzimuth: number;
    fillIntensity: number;
    exposure: number;
    celSteps: number;
    roughness: number;
    metalness: number;
    fog: boolean;
    fogIntensity: number;
    shadows: boolean;
}

export const VISUAL_RANGES = {
    outlineScale: [1, 5, 1], outlineThreshold: [0.01, 1, 0.01],
    occlusionRadius: [0, 12, 0.1], occlusionBias: [0, 3, 0.05],
    occlusionBlur: [1, 25, 2], occlusionSamples: [8, 64, 8],
    ambientIntensity: [0, 2, 0.05], lightIntensity: [0, 3, 0.05],
    lightInclination: [0, 180, 5], lightAzimuth: [0, 360, 5],
    fillIntensity: [0, 2, 0.05], exposure: [0.1, 3, 0.05], celSteps: [2, 16, 1],
    roughness: [0, 1, 0.01], metalness: [0, 1, 0.01], fogIntensity: [1, 100, 1],
} as const;

export function visualSettingsForPreset(preset: RenderPreset): VisualSettings {
    const props = presetCanvasProps(preset);
    const renderer = { ...DefaultCanvas3DParams.renderer, ...props.renderer };
    const shading = presetShading(preset);
    return {
        version: 1, preset,
        shading: shading.ignoreLight ? 'flat' : shading.celShaded ? 'cel' : 'smooth',
        projection: props.camera?.mode ?? 'perspective', backgroundColor: renderer.backgroundColor,
        outline: props.postprocessing?.outline?.name === 'on',
        outlineScale: 1, outlineThreshold: 0.33, outlineColor: 0x000000, outlineTransparent: true,
        occlusion: props.postprocessing?.occlusion?.name === 'on',
        occlusionRadius: 5, occlusionBias: 0.8, occlusionBlur: 15, occlusionSamples: 32,
        ambientIntensity: renderer.ambientIntensity, exposure: renderer.exposure, celSteps: renderer.celSteps,
        lightIntensity: renderer.light[0].intensity, lightInclination: renderer.light[0].inclination,
        lightAzimuth: renderer.light[0].azimuth, fillIntensity: renderer.light[1]?.intensity ?? 0,
        roughness: 1, metalness: 0,
        fog: props.cameraFog?.name === 'on', fogIntensity: 15, shadows: false,
    };
}

/** Reject invalid imports before they can affect the current scene. */
export function parseVisualSettings(value: unknown): VisualSettings {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('expected a visual settings object');
    const v = value as Record<string, unknown>;
    if (v.version !== 1 || !RENDER_PRESETS.includes(v.preset as RenderPreset)) throw new Error('unsupported visual settings version or preset');
    if (typeof v.shading !== 'string' || !['smooth', 'flat', 'cel'].includes(v.shading)
        || typeof v.projection !== 'string' || !['perspective', 'orthographic'].includes(v.projection)) {
        throw new Error('invalid shading or projection');
    }
    for (const key of ['outline', 'outlineTransparent', 'occlusion', 'fog', 'shadows']) {
        if (typeof v[key] !== 'boolean') throw new Error(`invalid setting: ${key}`);
    }
    for (const key of ['backgroundColor', 'outlineColor']) {
        if (!Number.isInteger(v[key]) || Number(v[key]) < 0 || Number(v[key]) > 0xffffff) throw new Error(`invalid setting: ${key}`);
    }
    for (const [key, [min, max, step]] of Object.entries(VISUAL_RANGES)) {
        const n = v[key];
        if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max
            || (step >= 1 && Math.abs((n - min) / step - Math.round((n - min) / step)) > 1e-6)) {
            throw new Error(`invalid setting: ${key} (expected ${min}–${max})`);
        }
    }
    // Copy known fields only, so unrelated content in imported JSON is discarded.
    const result = visualSettingsForPreset(v.preset as RenderPreset);
    for (const key of Object.keys(result)) Object.assign(result, { [key]: v[key] });
    return result;
}

export function visualShading(s: VisualSettings) {
    return {
        ignoreLight: s.shading === 'flat', celShaded: s.shading === 'cel',
        material: { roughness: s.roughness, metalness: s.metalness, bumpiness: 0 },
    };
}

export function visualCanvasProps(s: VisualSettings): PartialCanvas3DProps {
    return {
        camera: { mode: s.projection },
        cameraFog: s.fog ? { name: 'on', params: { intensity: s.fogIntensity } } : { name: 'off', params: {} },
        renderer: {
            backgroundColor: Color(s.backgroundColor), ambientIntensity: s.ambientIntensity,
            exposure: s.exposure, celSteps: s.celSteps,
            light: [
                { inclination: s.lightInclination, azimuth: s.lightAzimuth, color: Color(0xffffff), intensity: s.lightIntensity },
                ...(s.fillIntensity > 0 ? [{ inclination: 60, azimuth: 130, color: Color(0xffffff), intensity: s.fillIntensity }] : []),
            ],
        },
        postprocessing: {
            enabled: true,
            outline: s.outline ? {
                name: 'on', params: { scale: s.outlineScale, threshold: s.outlineThreshold, color: Color(s.outlineColor), includeTransparent: s.outlineTransparent },
            } : { name: 'off', params: {} },
            occlusion: s.occlusion ? {
                name: 'on', params: {
                    multiScale: { name: 'off', params: {} }, radius: s.occlusionRadius, bias: s.occlusionBias,
                    blurKernelSize: s.occlusionBlur, blurDepthBias: 0.5, samples: s.occlusionSamples,
                    resolutionScale: 1, color: Color(0x000000), transparentThreshold: 0.4,
                },
            } : { name: 'off', params: {} },
            shadow: s.shadows ? { name: 'on', params: { steps: 1, maxDistance: 3, tolerance: 1 } } : { name: 'off', params: {} },
        },
    };
}
