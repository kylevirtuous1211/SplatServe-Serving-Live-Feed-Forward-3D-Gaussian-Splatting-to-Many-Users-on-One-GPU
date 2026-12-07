// Phase 5 (G28): several users on one page, plus a dashboard. Opened as multi.html.
//
// The simplest version: one <iframe> per user, each running the whole single-user viewer
// (index.html with ssu_play). Every iframe asks the browser for its own GPU device and buffers,
// like one VM per user; sharing one device between the views is #8 item 4.
//
// URL parameters (all optional):
//   users=4               how many users (iframes), at most 4 (one colour each)
//   src=ssu/fake-q8       folder with user<r>/<keyframe:04d>.ssu (G20 recordings: src=ssu/rec-q8&first=0000)
//   first=0001            keyframe of the first file
//   play=60               updates per user before looping
//   period=1000           ms between one user's updates; user r swaps at r/users of the period
import { FakeStatusSource, type ServerStatus, type StatusSource } from './status-source';
import type { SsuStats } from './ssu-player';
import { sparkline, HISTORY } from './sparkline';

const params = new URLSearchParams(window.location.search);
const MAX_USERS = 4;   // four validated identity colours; more users would need another layout
const users = Math.min(MAX_USERS, parseInt(params.get('users') ?? '4'));
const src = params.get('src') ?? 'ssu/fake-q8';
const first = params.get('first') ?? '0001';   // first keyframe file; G20's recordings start at 0000
const play = params.get('play') ?? '60';
const period = parseFloat(params.get('period') ?? '1000');

const P95_MAX_MS = 200;      // shared scale so users compare at a glance
const APPLY_MAX_MS = 50;
const SLO_S = 1;
const colour = (r: number) => `var(--series-${r + 1})`;
const $ = (id: string) => document.getElementById(id)!;

// ------------------------------------------------------------------------------------------------
// Header: user count, clock, live indicator
// ------------------------------------------------------------------------------------------------
$('user-count').textContent = String(users);
const clock = $('clock');
const tick = () => { clock.textContent = new Date().toLocaleTimeString('zh-TW', { hour12: false }); };
tick();
setInterval(tick, 1000);

// ------------------------------------------------------------------------------------------------
// The views: one panel per user
// ------------------------------------------------------------------------------------------------
const grid = $('grid');
if (users === 1) grid.style.gridTemplateColumns = '1fr';
interface View { frame: HTMLIFrameElement; kf: HTMLElement; apply: HTMLElement; fps: HTMLElement; }
const views: View[] = [];
for (let r = 0; r < users; r++) {
    const panel = document.createElement('div');
    panel.className = 'panel';
    const offset = Math.round((r * period) / users);
    panel.innerHTML = `
      <div class="panel-head">
        <span class="swatch" style="background:${colour(r)}"></span><span class="name">user ${r}</span>
        <span class="metrics"><span>keyframe <b data-k="kf">–</b></span><span>套用 <b data-k="apply">–</b> ms</span><span><b data-k="fps">–</b> fps</span></span>
      </div>
      <div class="view"><iframe title="user ${r}" src="./?model_url=${src}/user${r}/${first}.ssu&ssu_play=${play}&ssu_period=${period}&ssu_offset=${offset}&ssu_label=0"></iframe></div>`;
    grid.appendChild(panel);
    const q = (k: string) => panel.querySelector(`[data-k="${k}"]`) as HTMLElement;
    views.push({ frame: panel.querySelector('iframe')!, kf: q('kf'), apply: q('apply'), fps: q('fps') });
}

// ------------------------------------------------------------------------------------------------
// Server card: numbers from a StatusSource (fake until the server reports its state)
// ------------------------------------------------------------------------------------------------
const source: StatusSource = new FakeStatusSource(users, period);
const memSpark = sparkline('var(--neutral-line)', 'auto', (v) => `${Math.round(v).toLocaleString()} MiB`, '秒');
$('mem-spark').appendChild(memSpark.el);
const memHistory: number[] = [];
const p95History: number[][] = Array.from({ length: users }, () => []);
const p95Rows = $('p95-rows');
const p95Cells = Array.from({ length: users }, (_, r) => {
    const row = document.createElement('div');
    row.className = 'row p95';
    row.innerHTML = `<span class="who"><span class="swatch" style="background:${colour(r)}"></span>user ${r}</span>`
        + `<span data-k="spark"></span><span class="num" data-k="v">–</span><span class="num" data-k="s"></span>`;
    p95Rows.appendChild(row);
    const spark = sparkline(colour(r), P95_MAX_MS, (v) => `${v.toFixed(0)} ms`, '秒');
    row.querySelector('[data-k="spark"]')!.appendChild(spark.el);
    return { spark, v: row.querySelector('[data-k="v"]') as HTMLElement, s: row.querySelector('[data-k="s"]') as HTMLElement };
});

function showServer(s: ServerStatus) {
    $('users').textContent = String(s.users);
    $('mem').textContent = s.gpuMemMiB.toLocaleString();
    $('server-badge').style.display = s.fake ? '' : 'none';
    memHistory.push(s.gpuMemMiB);
    if (memHistory.length > HISTORY) memHistory.shift();
    memSpark.update(memHistory);
    s.p95.forEach((sec, r) => {
        if (!p95Cells[r]) return;
        const h = p95History[r];
        h.push(sec * 1000);
        if (h.length > HISTORY) h.shift();
        p95Cells[r].spark.update(h);
        p95Cells[r].v.textContent = `${(sec * 1000).toFixed(0)} ms`;
        const ok = sec <= SLO_S;
        p95Cells[r].s.innerHTML = ok ? '<span class="status ok">✓ 達標</span>' : '<span class="status bad">✕ 超標</span>';
    });
}
source.subscribe(showServer);

// ------------------------------------------------------------------------------------------------
// Browser card: each iframe's replay stats (same origin, so readable)
// ------------------------------------------------------------------------------------------------
const browserRows = $('browser-rows');
const browserCells = views.map((_, r) => {
    const row = document.createElement('div');
    row.className = 'row browser';
    row.innerHTML = `<span class="who"><span class="swatch" style="background:${colour(r)}"></span>user ${r}</span>`
        + `<span data-k="spark"></span><span class="num" data-k="last">–</span><span class="num muted" data-k="p50">–</span><span class="num muted" data-k="fps">–</span>`;
    browserRows.appendChild(row);
    const spark = sparkline(colour(r), APPLY_MAX_MS, (v) => `${v.toFixed(1)} ms`, '包');
    row.querySelector('[data-k="spark"]')!.appendChild(spark.el);
    const q = (k: string) => row.querySelector(`[data-k="${k}"]`) as HTMLElement;
    return { spark, last: q('last'), p50: q('p50'), fps: q('fps') };
});

function median(xs: number[]): number {
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
}

const lastApplied = views.map(() => 0);
const lastSeen = views.map(() => 0);
function showBrowser() {
    let live = false;
    views.forEach((v, r) => {
        const stats = (v.frame.contentWindow as any)?.__ssu as SsuStats | undefined;
        if (!stats || stats.gpuDoneMs.length === 0) return;
        if (stats.applied !== lastApplied[r]) { lastApplied[r] = stats.applied; lastSeen[r] = performance.now(); }
        if (performance.now() - lastSeen[r] < 2 * period) live = true;
        const ms = stats.gpuDoneMs;
        const last = ms[ms.length - 1];
        v.frame.classList.add('ready');   // reveal the view once it has drawn an update
        v.kf.textContent = String(stats.keyframe);
        v.apply.textContent = last.toFixed(1);
        v.fps.textContent = String(stats.fps || '–');
        const c = browserCells[r];
        c.spark.update(ms);
        c.last.textContent = last.toFixed(1);
        c.p50.textContent = median(ms.slice(-HISTORY)).toFixed(1);
        c.fps.textContent = String(stats.fps || '–');
    });
    $('live').classList.toggle('live', live);
    $('live-text').textContent = live ? 'LIVE' : '載入中';
}
setInterval(showBrowser, 500);
