/** Scene-wide appearance, independent of atom selections and representation choices. */
import { DefaultCanvas3DParams, PartialCanvas3DProps } from 'molstar/lib/mol-canvas3d/canvas3d';
import { Color } from 'molstar/lib/mol-util/color';
import { RenderPreset } from '../parser/types';

export function presetShading(name: RenderPreset) {
    return { ignoreLight: name === 'illustrative', celShaded: name === 'toon' };
}

export function presetCanvasProps(name: RenderPreset): PartialCanvas3DProps {
    const defaults = DefaultCanvas3DParams;
    const outlined = name === 'illustrative' || name === 'toon';
    const studio = name === 'studio';
    // Burette's illustrative recipe: unlit geometry, a thin black contour, SSAO,
    // and no cast shadows. See PreviewExtension/Web/viewer.js in its source.
    // Our light background and orthographic camera are deliberate additions.
    return {
        camera: { mode: name === 'default' ? defaults.camera.mode : 'orthographic' },
        cameraFog: name === 'default' ? defaults.cameraFog : { name: 'off', params: {} },
        renderer: {
            backgroundColor: Color(name === 'default' ? 0x14161a : studio ? 0xf0f2f5 : 0xffffff),
            ambientIntensity: studio ? 0.6 : defaults.renderer.ambientIntensity,
            light: studio ? [
                { inclination: 140, azimuth: 310, color: Color(0xffffff), intensity: 0.6 },
                { inclination: 60, azimuth: 130, color: Color(0xffffff), intensity: 0.2 },
            ] : defaults.renderer.light,
            celSteps: name === 'toon' ? 3 : defaults.renderer.celSteps,
        },
        postprocessing: {
            enabled: true,
            outline: outlined ? {
                name: 'on',
                params: { scale: 1, threshold: 0.33, color: Color(0x000000), includeTransparent: true },
            } : { name: 'off', params: {} },
            occlusion: name === 'toon' ? { name: 'off', params: {} } : {
                name: 'on',
                params: {
                    multiScale: { name: 'off', params: {} },
                    radius: 5, bias: 0.8, blurKernelSize: 15, blurDepthBias: 0.5,
                    samples: 32, resolutionScale: 1, color: Color(0x000000), transparentThreshold: 0.4,
                },
            },
            shadow: { name: 'off', params: {} },
        },
    };
}
