import { randomBytes } from 'crypto';
import { Network, networks, Row } from './api';

const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const escape = (s: string) => s.replace(/[&<>"]/g, (c) => entities[c]);

export type BoardModel = { title: string; rows: Row[]; message?: string; refreshed?: { at: number; next: number };
  from?: string;
  network?: Network;
  page?: number;
  pageSize?: number;
  expanded?: { key: string; history: boolean };
  historyRows?: Row[];
  historyError?: string;
  historyControl?: boolean;
  historyLoading?: boolean;
  positions: ReadonlyMap<string, string> };

export const DEFAULT_PAGE_SIZE = 5;
export const MAX_PAGE_SIZE = 20;
export const lastPage = (rows: Row[], pageSize: number) => Math.max(0, Math.ceil(rows.length / pageSize) - 1);
export const nextTrain = (rows: Row[]) => rows.find((r) => r.state !== 'cancelled');

/** A station-sign style board. */
export function boardHtml(model: BoardModel): string {
  const { timeZone, credit } = networks[model.network ?? 'gb'];
  const nonce = randomBytes(16).toString('base64');
  const next = nextTrain(model.rows);
  const page = model.page ?? 0;
  const pageSize = model.pageSize ?? DEFAULT_PAGE_SIZE;
  const history = page < 0;
  const historyRows = model.historyRows ?? [];
  const start = history ? (-page - 1) * pageSize : page * pageSize;
  const visible = history ? historyRows.slice(start, start + pageSize).reverse() : model.rows.slice(start, start + pageSize);
  const earlierDisabled = model.historyLoading || (history && -page >= Math.ceil(historyRows.length / pageSize));
  const laterDisabled = !history && page >= lastPage(model.rows, pageSize);
  const navigation = model.historyControl ? `<nav aria-label="Departure pages">
<button data-page="${page - 1}"${earlierDisabled ? ' disabled' : ''}>&larr; Show earlier</button>
<span>${history ? 'Recent departures' : `${page + 1} / ${lastPage(model.rows, pageSize) + 1}`}</span>
<button data-page="${page + 1}"${laterDisabled ? ' disabled' : ''}>Show later &rarr;</button>
</nav>` : '';
  const renderRows = (rows: Row[], history: boolean) => rows
    .map((r) => {
      const open = model.expanded?.key === r.key && model.expanded.history === history;
      const report = r.trainId ? model.positions.get(r.trainId) : undefined;
      const inline = !history && r === next && report ? `<span class="report" title="${escape(report)}">${escape(report)}</span>` : '';
      let below = '';
      if (open) {
        const stops = [{ name: model.from ?? '', time: r.time }, ...r.stops]
          .map((s, n) => `<li>${n ? '&#9675;' : '&#9679;'} <span class="dest">${escape(s.name)}</span> ${escape(s.time)}</li>`)
          .join('');
        const position = inline || history ? '' : `<p>${escape(report ?? 'Position not available yet')}</p>`;
        below = `<div class="detail">${position}<ul>${stops}</ul></div>`;
      } else if (!history && r === next && r.calling.length) {
        below = `<div class="calling"><span class="tick">Calling at: ${escape(r.calling.join(', '))}</span></div>`;
      }
      return `<div class="row train" role="button" tabindex="0" aria-expanded="${open}" data-key="${escape(r.key)}" data-history="${history}"><span class="time">${r.time}</span><span class="dest">${escape(r.destination)}</span>${inline}
<span>${r.platform === '-' ? '' : `Plat ${escape(r.platform)}`}</span><span class="status ${r.state}">${escape(r.status)}</span></div>${below}`;
    })
    .join('');
  const rows = renderRows(visible, history);
  const message = history
    ? model.historyLoading ? 'Loading recent departures...' : model.historyError ?? (historyRows.length ? '' : 'No reported departures in the last hour (since midnight at the start of the day).')
    : model.message ?? (model.rows.length ? '' : 'No departures found');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">
body { background: #0a0a0a; color: #ffc21a; font: 15px ui-monospace, Menlo, Consolas, monospace; padding: 8px 16px; margin: 0; box-sizing: border-box; min-height: 100vh; display: flex; flex-direction: column; }
.bottom { margin-top: auto; }
h1 { font-size: 13px; font-weight: normal; margin: 0 0 8px; opacity: .75; }
.row { display: flex; gap: 14px; padding: 2px 0; }
.dest { flex: 1; }
.train:has(.report) .dest { flex: 0 1 auto; }
.report { flex: 1; min-width: 0; align-self: center; font-size: 13px; opacity: .65; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.status { min-width: 92px; text-align: right; }
.train { cursor: pointer; }
.train:hover { background: #1f1a0a; }
button { background: transparent; color: inherit; border: 1px solid #ffc21a66; padding: 3px 8px; font: inherit; cursor: pointer; }
nav { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 8px; font-size: 12px; }
button:enabled:hover { background: #30260a; }
button:disabled { opacity: .4; cursor: default; }
.detail { border-left: 1px solid #ffc21a; margin: 2px 0 8px 16px; padding-left: 14px; max-width: 460px; }
.detail p { margin: 4px 0; opacity: .75; }
.detail ul { list-style: none; margin: 0; padding: 0; }
.detail li { display: flex; gap: 8px; }
.ontime { color: #4cd964; }
.late { color: #ff7a1a; }
.cancelled { color: #ff5c5c; }
.calling { overflow: hidden; white-space: nowrap; }
.tick { display: inline-block; padding-left: 100%; animation: tick 25s linear infinite; }
@keyframes tick { to { transform: translateX(-100%); } }
@media (prefers-reduced-motion: reduce) { .tick { animation: none; padding-left: 0; white-space: normal; } }
.clock { text-align: center; font-size: 26px; padding-top: 4px; }
.foot { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 4px 16px; margin-top: 8px; font-size: 11px; opacity: .6; }
#updated { margin-left: auto; }
</style></head><body>
<h1>${escape(model.title)}</h1>
${rows}
${navigation}
${message ? `<p>${escape(message)}</p>` : ''}
<div class="bottom">
<div class="clock" id="clock"></div>
<div class="foot">
<footer>${escape(credit)}, via Trainiac</footer>
<div id="updated"></div>
</div>
</div>
<script nonce="${nonce}">
const api = acquireVsCodeApi();
const currentPageSize = ${pageSize};
const expanded = ${Boolean(model.expanded)};
let resizeTimer;
const measureCapacity = () => {
  if (expanded || document.hidden) return;
  const row = document.querySelector('.train');
  if (!row) return;
  const rowHeight = row.getBoundingClientRect().height;
  if (!rowHeight || !window.innerHeight) return;
  const bodyStyle = getComputedStyle(document.body);
  let used = parseFloat(bodyStyle.paddingTop) + parseFloat(bodyStyle.paddingBottom);
  for (const child of document.body.children) {
    if (child.classList.contains('train')) continue;
    const style = getComputedStyle(child);
    if (style.display === 'none') continue;
    used += child.getBoundingClientRect().height + parseFloat(style.marginBottom);
    if (!child.classList.contains('bottom')) used += parseFloat(style.marginTop);
  }
  const capacity = Math.max(1, Math.min(${MAX_PAGE_SIZE}, Math.floor((window.innerHeight - used) / rowHeight)));
  if (capacity !== currentPageSize) api.postMessage({ capacity, basedOn: currentPageSize });
};
const scheduleMeasure = () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(measureCapacity, 100);
};
window.addEventListener('resize', scheduleMeasure);
document.addEventListener('visibilitychange', scheduleMeasure);
scheduleMeasure();
for (const button of document.querySelectorAll('button[data-page]')) {
  button.addEventListener('click', () => api.postMessage({ page: Number(button.dataset.page) }));
}
for (const row of document.querySelectorAll('.train')) {
  const toggle = () => api.postMessage({ toggle: row.dataset.key, history: row.dataset.history === 'true' });
  row.addEventListener('click', toggle);
  row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
}
const clock = document.getElementById('clock');
const formatter = new Intl.DateTimeFormat('en-GB', { timeZone: '${timeZone}', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const time = (ms) => formatter.format(new Date(ms));
const refreshed = ${JSON.stringify(model.refreshed ?? null)};
const updated = document.getElementById('updated');
const tick = () => {
  clock.textContent = time(Date.now());
  if (refreshed) {
    const left = Math.ceil((refreshed.next - Date.now()) / 1000);
    updated.textContent = 'Updated ' + time(refreshed.at) + ' \\u00b7 ' +
      (left > 0 ? 'next in ' + left + 's' : 'refresh waits until VS Code is focused');
  }
};
tick(); setInterval(tick, 1000);
</script>
</body></html>`;
}
