// Phase 4 (G28): replay one user's recorded updates, one per second, into the buffers the renderer
// already draws from. Every update has the same number of Gaussians, so the GPU buffers are made
// once (by ssu-loader.ts) and each update overwrites them with writeBuffer; nothing is reallocated.
//
// URL parameters:
//   ssu_play=60        replay this many updates, starting at model_url's keyframe, then loop
//   ssu_period=1000    ms between updates (the server sends one keyframe per user per second)
//   ssu_offset=0       ms into each period at which this viewer swaps, on the wall clock, so several
//                      viewers stagger like the server's users (user r of N at r/N of the period)
//   ssu_label=1        0 hides the on-screen label (multi.html shows the numbers itself)
//
// Files follow bench/stream_client.py --record: <dir>/<keyframe:04d>.ssu.
// Each applied update's timings go to window.__ssu (see SsuStats) for later measurement (Phase 6).
// "cpu" covers parse + evaluate + queuing the two writeBuffer calls; "gpu done" runs until
// onSubmittedWorkDone resolves, so it also waits for any frame the GPU was drawing at the time.
import type { PLYObject } from '../ply-loader';
import { log } from '../utils/simple-console';
import { parseSsu, evaluateAt, type Evaluated, type SsuUpdate } from './ssu';
import { ssuOptionsFromUrl } from './ssu-loader';

export interface SsuStats {
    user: number;
    keyframe: number;      // keyframe of the update on screen
    applied: number;
    // per applied update, ms: parse + evaluate on the CPU, then until the GPU finished the copy
    cpuMs: number[];
    gpuDoneMs: number[];
    fps: number;           // animation frames in the last full second (the renderer draws one per frame)
}

function percentile(xs: number[], p: number): number {
    if (xs.length === 0) return NaN;
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

function overlay(): HTMLDivElement {
    const div = document.createElement('div');
    div.style.cssText = 'position:fixed;left:8px;bottom:8px;padding:4px 8px;background:rgba(0,0,0,0.6);'
        + 'color:#fff;font:12px monospace;z-index:1000;pointer-events:none;white-space:pre';
    document.body.appendChild(div);
    return div;
}

export async function startSsuPlayer(firstUrl: string, device: GPUDevice, pc: PLYObject, params: URLSearchParams): Promise<void> {
    const count = parseInt(params.get('ssu_play') ?? '60');
    const period = parseFloat(params.get('ssu_period') ?? '1000');
    const offset = parseFloat(params.get('ssu_offset') ?? '0');
    const opts = ssuOptionsFromUrl(params);

    const m = firstUrl.match(/^(.*\/)(\d+)\.ssu$/);
    if (!m) throw new Error(`ssu_play needs a model_url like .../0001.ssu, got ${firstUrl}`);
    const [, dir, first] = m;
    const pad = first.length, start = parseInt(first);

    // Load every file up front so the replay measures applying an update, not downloading it.
    log(`▶️ replay: loading up to ${count} updates from ${dir}...`);
    const t0 = performance.now();
    const buffers: ArrayBuffer[] = [];
    for (let k = start; k < start + count; k++) {
        const url = `${dir}${String(k).padStart(pad, '0')}.ssu`;
        const r = await fetch(url, { cache: 'no-store' });
        if (!r.ok) break;
        buffers.push(await r.arrayBuffer());
    }
    // Keep the raw messages and parse each one when it is applied, as a WebSocket viewer would:
    // parsing is part of applying an update, and q8 decoded up front would take 6.5 MB per update.
    const mb = buffers.reduce((a, b) => a + b.byteLength, 0) / 1e6;
    log(`▶️ replay: ${buffers.length} updates from ${dir}, ${mb.toFixed(1)} MB, loaded in ${(performance.now() - t0).toFixed(0)} ms`);
    if (buffers.length === 0) return;

    const stats: SsuStats = { user: -1, keyframe: -1, applied: 0, cpuMs: [], gpuDoneMs: [], fps: 0 };
    (window as any).__ssu = stats;
    const label = overlay();
    if (params.get('ssu_label') === '0') label.style.display = 'none';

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
    let index = 0;

    const apply = () => {
        const a = performance.now();
        const u: SsuUpdate = parseSsu(buffers[index]);
        scratch = evaluateAt(u, opts.t, opts, scratch);
        device.queue.writeBuffer(pc.gaussian_3d_buffer, 0, scratch.gaussian);
        device.queue.writeBuffer(pc.sh_buffer, 0, scratch.sh);
        const b = performance.now();
        device.queue.onSubmittedWorkDone().then(() => {
            const c = performance.now();
            stats.user = u.header.user;
            stats.keyframe = u.header.keyframe;
            stats.applied++;
            stats.cpuMs.push(b - a);
            stats.gpuDoneMs.push(c - a);
            label.textContent = `user ${u.header.user}  keyframe ${u.header.keyframe}  (${stats.applied}, ${buffers.length} files)\n`
                + `apply: cpu ${(b - a).toFixed(1)} ms, gpu done ${(c - a).toFixed(1)} ms`;
            if (stats.applied % buffers.length === 0) {
                log(`⏱️ ${stats.applied} updates applied: cpu p50 ${percentile(stats.cpuMs, 50).toFixed(1)} / p95 ${percentile(stats.cpuMs, 95).toFixed(1)} ms, `
                    + `gpu done p50 ${percentile(stats.gpuDoneMs, 50).toFixed(1)} / p95 ${percentile(stats.gpuDoneMs, 95).toFixed(1)} ms`);
            }
        });
        index = (index + 1) % buffers.length;
    };
    // Show the first update now, then swap at `offset` ms into every period of the wall clock.
    apply();
    const wait = ((offset - Date.now()) % period + period) % period;
    setTimeout(() => {
        apply();
        setInterval(apply, period);
    }, wait);
}
