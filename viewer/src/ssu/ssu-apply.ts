// Applying one SSU1 update to the buffers the renderer draws from, shared by the replay player
// (ssu-player.ts) and the external mode (ssu-external.ts). Every update has the same number of
// Gaussians, so the GPU buffers made by ssu-loader.ts are overwritten with writeBuffer, never
// reallocated. Timings and the frame rate go to window.__ssu for the pages that embed the viewer.
import type { PLYObject } from '../ply-loader';
import { parseSsu, evaluateAt, type Evaluated, type EvaluateOptions } from './ssu';

export interface SsuStats {
    user: number;
    keyframe: number;      // keyframe of the update on screen
    applied: number;
    // per applied update, ms: parse + evaluate on the CPU, then until the GPU finished the copy
    cpuMs: number[];
    gpuDoneMs: number[];
    fps: number;           // animation frames in the last full second (the renderer draws one per frame)
}

export interface Applied { user: number; keyframe: number; cpuMs: number; gpuDoneMs: number; }

const KEEP = 600;   // samples kept per series

export function createApplier(device: GPUDevice, pc: PLYObject, opts: { t: number } & EvaluateOptions) {
    const stats: SsuStats = { user: -1, keyframe: -1, applied: 0, cpuMs: [], gpuDoneMs: [], fps: 0 };
    (window as any).__ssu = stats;

    // Count animation frames per second; the renderer submits one frame per requestAnimationFrame.
    let frames = 0, since = performance.now();
    const countFrame = (now: number) => {
        frames++;
        if (now - since >= 1000) {
            stats.fps = Math.round((frames * 1000) / (now - since));
            frames = 0;
            since = now;
        }
        requestAnimationFrame(countFrame);
    };
    requestAnimationFrame(countFrame);

    let scratch: Evaluated | undefined;

    // Parse, evaluate and upload one update; resolves when the GPU has finished the copy.
    async function apply(buffer: ArrayBuffer): Promise<Applied> {
        const a = performance.now();
        const u = parseSsu(buffer);
        if (u.header.count !== pc.num_points) {
            throw new Error(`update has ${u.header.count} Gaussians, the buffers hold ${pc.num_points}`);
        }
        scratch = evaluateAt(u, opts.t, opts, scratch);
        device.queue.writeBuffer(pc.gaussian_3d_buffer, 0, scratch.gaussian);
        device.queue.writeBuffer(pc.sh_buffer, 0, scratch.sh);
        const b = performance.now();
        await device.queue.onSubmittedWorkDone();
        const c = performance.now();
        stats.user = u.header.user;
        stats.keyframe = u.header.keyframe;
        stats.applied++;
        stats.cpuMs.push(b - a);
        stats.gpuDoneMs.push(c - a);
        if (stats.cpuMs.length > KEEP) { stats.cpuMs.shift(); stats.gpuDoneMs.shift(); }
        return { user: u.header.user, keyframe: u.header.keyframe, cpuMs: b - a, gpuDoneMs: c - a };
    }

    return { apply, stats };
}

// Resolves once a frame drawn after this call has finished on the GPU: two animation frames
// (so the render loop has drawn with the new buffers), then the queue is drained.
export async function afterNextDrawnFrame(device: GPUDevice): Promise<void> {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await device.queue.onSubmittedWorkDone();
}
