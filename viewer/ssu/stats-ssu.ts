// Prints the header and per-channel min / max / mean of SSU1 updates, to check real recordings
// against StreamSplat's conventions before drawing them (G28 phase 7, step 1). No GPU needed.
//
//   npx esbuild ssu/stats-ssu.ts --bundle --platform=node --format=esm --outfile=<tmp>/stats.mjs
//   node <tmp>/stats.mjs <file.ssu> [<file.ssu> ...]
import fs from 'node:fs';
import { parseSsu } from '../src/ssu/ssu.ts';

// What StreamSplat's code says each channel should look like (model/model_utils.py key_activation).
const EXPECT: Record<string, string[]> = {
    xyz: ['x: pixel grid + offset, about -1..1', 'y: inverse depth, 0..1', 'z: about -1..1',
          'vx: tanh * 0.5 * dynamic_scalar', 'vy: tanh * 0.1 * dynamic_scalar', 'vz: tanh * 0.5 * dynamic_scalar'],
    rot: ['w (static, normalised)', 'x', 'y', 'z', 'dw (dynamic)', 'dx', 'dy', 'dz'],
    scale: ['sx: 0.1 * softplus, > 0', 'sz: 0.1 * softplus, > 0'],
    opacity: ['o0: 0.05..1 (sigmoid) or relu(v + 10) (exp)', 'o1: relu, >= 0', 'o2: sigmoid, 0..1'],
    rgb: ['r: sigmoid, 0..1', 'g: 0..1', 'b: 0..1'],
};

const files = process.argv.slice(2);
files.forEach((file, fi) => {
    const b = fs.readFileSync(file);
    const u = parseSsu(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
    const { fields, ...meta } = u.header;
    console.log(`\n=== ${file} (${(b.byteLength / 1e6).toFixed(2)} MB)`);
    console.log('header:', JSON.stringify(meta));
    if (fi > 0) return;   // channel table for the first file only
    for (const f of u.header.fields) {
        const v = u.fields[f.name];
        const n = f.shape[0], C = v.length / n;
        console.log(`\n${f.name} ${JSON.stringify(f.shape)} ${f.dtype}`);
        for (let c = 0; c < C; c++) {
            let mn = Infinity, mx = -Infinity, sum = 0;
            for (let i = 0; i < n; i++) {
                const x = v[i * C + c];
                if (x < mn) mn = x;
                if (x > mx) mx = x;
                sum += x;
            }
            const label = EXPECT[f.name]?.[c] ?? '';
            console.log(`  ch${c}  min ${mn.toFixed(4).padStart(9)}  max ${mx.toFixed(4).padStart(9)}  mean ${(sum / n).toFixed(4).padStart(9)}   ${label}`);
        }
    }
    // Quaternion length of the static rotation, and how many points StreamSplat would hide.
    const rot = u.fields.rot, xyz = u.fields.xyz;
    let qmin = Infinity, qmax = -Infinity, outside = 0;
    for (let i = 0; i < u.header.count; i++) {
        const q = Math.hypot(rot[i * 8], rot[i * 8 + 1], rot[i * 8 + 2], rot[i * 8 + 3]);
        qmin = Math.min(qmin, q); qmax = Math.max(qmax, q);
        const y = xyz[i * 6 + 1];
        if (y < 0 || y > 1) outside++;
    }
    console.log(`\nstatic quaternion length: ${qmin.toFixed(4)} .. ${qmax.toFixed(4)} (expect about 1)`);
    console.log(`inverse depth outside 0..1 at the anchor: ${outside} of ${u.header.count}`);
});
