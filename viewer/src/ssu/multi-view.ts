// Phase 5 (G28): several users on one page, plus a dashboard. Opened as multi.html.
//
// The simplest version: one <iframe> per user, each running the whole single-user viewer
// (index.html with ssu_play). Every iframe asks the browser for its own GPU device and buffers,
// like one VM per user; sharing one device between the views is #8 item 4.
//
// URL parameters (all optional):
//   users=4               how many users (iframes)
//   src=ssu/fake-q8       folder with user<r>/<keyframe:04d>.ssu
//   play=60               updates per user before looping
//   period=1000           ms between one user's updates; user r swaps at r/users of the period
import { FakeStatusSource, type ServerStatus, type StatusSource } from './status-source';
import type { SsuStats } from './ssu-player';

const params = new URLSearchParams(window.location.search);
const users = parseInt(params.get('users') ?? '4');
const src = params.get('src') ?? 'ssu/fake-q8';
const play = params.get('play') ?? '60';
const period = parseFloat(params.get('period') ?? '1000');

// ---- the views ----
const grid = document.getElementById('grid')!;
grid.style.gridTemplateColumns = users === 1 ? '1fr' : '1fr 1fr';
const frames: HTMLIFrameElement[] = [];
for (let r = 0; r < users; r++) {
    const cell = document.createElement('div');
    cell.className = 'cell';
    const frame = document.createElement('iframe');
    const offset = Math.round((r * period) / users);
    frame.src = `./?model_url=${src}/user${r}/0001.ssu&ssu_play=${play}&ssu_period=${period}&ssu_offset=${offset}`;
    const tag = document.createElement('div');
    tag.className = 'tag';
    tag.textContent = `user ${r}`;
    cell.append(frame, tag);
    grid.appendChild(cell);
    frames.push(frame);
}

// ---- server numbers: from a StatusSource, fake for now ----
const source: StatusSource = new FakeStatusSource(users, period);
const usersEl = document.getElementById('users')!;
const memEl = document.getElementById('mem')!;
const p95El = document.getElementById('p95')!;
const fakeNote = document.getElementById('fake-note')!;
const P95_BAR_MAX = 0.2;   // s; the bars show 0..0.2 s so differences between users are visible

function showServer(s: ServerStatus) {
    usersEl.textContent = String(s.users);
    memEl.textContent = s.gpuMemMiB.toLocaleString();
    fakeNote.style.display = s.fake ? '' : 'none';
    p95El.innerHTML = '';
    s.p95.forEach((v, r) => {
        const row = document.createElement('div');
        row.className = 'row';
        const pct = Math.min(100, (v / P95_BAR_MAX) * 100);
        const colour = v <= 1 ? 'var(--bar)' : 'var(--bad)';
        row.innerHTML = `<span>user ${r}</span><div class="track"><div class="fill" style="width:${pct}%;background:${colour}"></div></div>`
            + `<span>${(v * 1000).toFixed(0)} ms</span>`;
        p95El.appendChild(row);
    });
}
source.subscribe(showServer);

// ---- browser numbers: read each iframe's replay stats (same origin, so readable) ----
const viewersEl = document.getElementById('viewers')!;
function median(xs: number[]): number {
    if (xs.length === 0) return NaN;
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
}
function showViewers() {
    viewersEl.innerHTML = '';
    frames.forEach((frame, r) => {
        const stats = (frame.contentWindow as any)?.__ssu as SsuStats | undefined;
        const last = stats && stats.gpuDoneMs.length ? stats.gpuDoneMs[stats.gpuDoneMs.length - 1] : undefined;
        const tr = document.createElement('tr');
        tr.innerHTML = `<td>user ${r}</td><td>${stats && stats.keyframe >= 0 ? stats.keyframe : '載入中'}</td>`
            + `<td>${last !== undefined ? last.toFixed(1) : '–'}</td>`
            + `<td>${stats && stats.gpuDoneMs.length ? median(stats.gpuDoneMs).toFixed(1) : '–'}</td>`;
        viewersEl.appendChild(tr);
    });
}
setInterval(showViewers, 250);
