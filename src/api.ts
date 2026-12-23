// Trainiac API (https://traini.ac/developers). Free for personal, non-commercial use.
// Types are the subset of v1.d.ts (github.com/trainiac-hq/docs) that we read.

import { get as httpsGet } from 'node:https';

const BASE = 'https://api.traini.ac/v1';
const REQUEST_TIMEOUT_MS = 15_000;

export const networks = {
  gb: { label: 'Great Britain', timeZone: 'Europe/London', credit: 'Data © Network Rail Infrastructure Limited and Rail Delivery Group' },
  bay_area: { label: 'San Francisco Bay Area', timeZone: 'America/Los_Angeles', credit: 'Data provided by 511.org' },
};
export type Network = keyof typeof networks;
export type Station = { crs: string; name: string };
/** Routes saved before network selection belong to Great Britain. */
export type Route = { from: Station; to?: Station; network?: Network };
export type Place = { type: 'station'; crs: string; name: string } | { type: 'location'; name: string };
export type Estimate =
  | { type: 'actual'; at: string }
  | { type: 'forecast'; at: string }
  | { type: 'delayed_no_estimate' }
  | { type: 'no_information' }
  | { type: 'cancelled' };
export type Departure = {
  service_class: string;
  train?: { id: string | null; uid: string | null } | null;
  destination: Place;
  departs: { scheduled: string; estimate: Estimate; delay_minutes: number | null };
  platform: { type: 'known'; number: string } | { type: 'withheld' } | { type: 'unknown' };
  calling_points: { station: Place; time: Departure['departs'] }[];
  advertised: boolean;
};

export type Report = { location: Place | null; at: string; event: 'arrival' | 'departure'; delay_minutes: number | null };
export type Progress =
  | { type: 'not_started' }
  | { type: 'running' | 'finished' | 'unknown'; last_report: Report }
  | { type: 'cancelled'; reason: string | null };

export type Stop = { name: string; time: string };

export type Row = {
  /** Identifies the train between refreshes. */
  key: string;
  trainId: string | null;
  /** Stops after your station, with their times. */
  stops: Stop[];
  time: string;
  destination: string;
  platform: string;
  status: string;
  state: 'ok' | 'ontime' | 'late' | 'cancelled';
  departed: boolean;
  /** Minutes late, when there is an expected time. */
  late?: { minutes: number; expected: string };
  calling: string[];
};

/** ISO times carry the railway's own offset, so the clock time can be read straight off. */
export const clock = (iso: string): string => iso.slice(11, 16);

/** The booked time, followed by the expected one if it differs. */
export function stopTime({ scheduled, estimate }: Departure['departs']): string {
  if (estimate.type === 'cancelled') {
    return `${clock(scheduled)} cancelled`;
  }
  const expected = estimate.type === 'forecast' || estimate.type === 'actual' ? clock(estimate.at) : undefined;
  return expected && expected !== clock(scheduled) ? `${clock(scheduled)} exp ${expected}` : clock(scheduled);
}

export function describeProgress(progress: Progress | undefined): string {
  if (!progress) {
    return 'Position not available';
  }
  if (progress.type === 'not_started') {
    return 'Not started yet';
  }
  if (progress.type === 'cancelled') {
    return progress.reason ? `Cancelled: ${progress.reason}` : 'Cancelled';
  }
  if (progress.type === 'finished') {
    return 'Journey finished';
  }
  const { location, at, event, delay_minutes } = progress.last_report;
  const seen = `${event === 'arrival' ? 'arrived at' : 'left'} ${location?.name ?? 'an unnamed point'} ${clock(at)}`;
  const delay = delay_minutes ? `, ${Math.abs(delay_minutes)} min ${delay_minutes > 0 ? 'late' : 'early'}` : '';
  return `${progress.type === 'unknown' ? 'No recent report. Last seen' : 'Last seen'}: ${seen}${delay}`;
}

export function toRow(d: Departure): Row {
  const { estimate, delay_minutes } = d.departs;
  let status = 'On time';
  let state: Row['state'] = 'ok';
  let late: Row['late'];
  if (estimate.type === 'actual') {
    status = `Departed ${clock(estimate.at)}`;
  } else if (estimate.type === 'cancelled') {
    status = 'Cancelled';
    state = 'cancelled';
  } else if (estimate.type === 'delayed_no_estimate') {
    status = 'Delayed';
    state = 'late';
  } else if (estimate.type === 'no_information') {
    status = 'Scheduled'; // nothing live yet, which is not the same as on time
  } else if (delay_minutes !== null && delay_minutes > 0) {
    status = `Exp ${clock(estimate.at)}`;
    state = 'late';
    late = { minutes: delay_minutes, expected: clock(estimate.at) };
  } else {
    state = 'ontime';
  }
  return {
    late,
    key: d.train?.uid ?? d.train?.id ?? `${d.departs.scheduled} ${d.destination.name}`,
    trainId: d.train?.id ?? null,
    stops: d.calling_points.map((c) => ({ name: c.station.name, time: stopTime(c.time) })),
    time: clock(d.departs.scheduled),
    destination: d.destination.name,
    platform: d.platform.type === 'known' ? d.platform.number : '-',
    status,
    state,
    departed: estimate.type === 'actual',
    calling: d.calling_points.map((c) => c.station).filter((s) => s.type === 'station').map((s) => s.name),
  };
}

function isPublicService(d: Departure): boolean {
  return d.advertised && d.service_class !== 'freight' && d.service_class !== 'empty_stock';
}

export function toRows(departures: Departure[]): Row[] {
  return departures
    .filter(isPublicService)
    .map(toRow)
    .filter((r) => !r.departed);
}

export const sameRoute = (a: Route, b: Route): boolean =>
  (a.network ?? 'gb') === (b.network ?? 'gb') && a.from.crs === b.from.crs && a.to?.crs === b.to?.crs;

/** Newest first, no repeats: the tracked route followed by up to three earlier ones. */
export function remember(history: Route[], ...latest: (Route | undefined)[]): Route[] {
  const all = [...latest.filter((r): r is Route => Boolean(r)), ...history];
  return all.filter((r, i) => all.findIndex((other) => sameRoute(r, other)) === i).slice(0, 4);
}

/** The single line shown in the status bar. */
export function summarise(rows: Row[], label: string): { text: string; state: Row['state'] } {
  const first = rows[0];
  if (!first) {
    return { text: label ? `No trains to ${label}` : 'No trains found', state: 'ok' };
  }
  if (first.state === 'cancelled') {
    const next = rows.find((r) => r.state !== 'cancelled');
    return { text: `$(circle-slash) ${first.time} cancelled${next ? `, next ${next.time}` : ''}`, state: 'cancelled' };
  }
  const platform = first.platform === '-' ? '' : `  Plat ${first.platform}`;
  const warning = first.state === 'late' ? '$(warning) ' : '';
  const status = first.late ? `${first.late.minutes} min late (${first.late.expected})` : first.status;
  return { text: `${warning}${first.time} ${label || first.destination}${platform}  ${status}`, state: first.state };
}

/** Set from Retry-After when the service says it is rate limited or busy. */
let pausedUntil = 0;

/** Replaced by the extension so requests show up in its output channel. */
let log: (line: string, level: 'debug' | 'info' | 'error') => void = () => {};
export const setLog = (fn: typeof log) => (log = fn);

function exceptionDetails(error: unknown): string {
  const seen = new Set<Error>();
  const describe = (value: unknown): string => {
    if (!(value instanceof Error)) {
      return String(value);
    }
    if (seen.has(value)) {
      return '[Circular error cause]';
    }
    seen.add(value);
    const stack = value.stack ?? `${value.name}: ${value.message}`;
    const cause = value.cause;
    return cause === undefined
      ? stack
      : `${stack}\nCaused by: ${describe(cause)}`;
  };
  return describe(error).replace(/https?:\/\/[^\s"'<>]+/g, '<URL>');
}

async function get<T>(operation: string, path: string, network: Network, cancel?: AbortSignal): Promise<T> {
  const url = BASE + path + (network === 'gb' ? '' : `&network=${network}`);
  if (Date.now() < pausedUntil) {
    throw new Error('Train service is busy, try again shortly');
  }
  const started = Date.now();
  let timeoutHandle: NodeJS.Timeout | undefined;
  let response: { status: number; text: string };
  try {
    // Avoid the extension host's global fetch transport; keep its proxy-aware HTTPS support.
    response = await new Promise<{ status: number; text: string }>((resolve, reject) => {
      const request = httpsGet(url, {
        headers: { 'User-Agent': 'onlyutkarsh.nexttrain' },
        signal: cancel,
      }, (incoming) => {
        const status = incoming.statusCode ?? 0;
        if (status === 429 || status === 503) {
          pausedUntil = Date.now() + (Number(incoming.headers['retry-after']) || 1) * 1000;
        }
        let text = '';
        incoming.setEncoding('utf8');
        incoming.on('data', (chunk: string) => { text += chunk; });
        incoming.once('error', reject);
        incoming.once('end', () => resolve({ status, text }));
      });
      request.once('error', reject);
      timeoutHandle = setTimeout(() => {
        const error = Object.assign(new Error(`Train service request timed out after ${REQUEST_TIMEOUT_MS}ms`), {
          code: 'ETIMEDOUT',
        });
        reject(error);
        request.destroy(error);
      }, REQUEST_TIMEOUT_MS);
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (!cancel?.aborted) {
      const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined;
      log(`${operation} exception:\n${exceptionDetails(error)}`, 'debug');
      log(`${operation} failed after ${Date.now() - started}ms${code ? ` (${code})` : ''}`, 'error');
    }
    throw new Error(`Could not reach the train service (${reason})`, { cause: error });
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }
  }
  let body: { type: 'ok'; data: T } | { type: 'error'; error: { message: string } } | undefined;
  try {
    body = JSON.parse(response.text);
  } catch (error) {
    log(`${operation} exception:\n${exceptionDetails(error)}`, 'debug');
    log(`${operation}: invalid JSON (HTTP ${response.status})`, 'error');
    throw new Error(`Train service returned invalid JSON (HTTP ${response.status})`, { cause: error });
  }
  if (body?.type !== 'ok') {
    const error = new Error(body?.error?.message ?? `Train service returned HTTP ${response.status}`);
    log(`${operation} exception:\n${exceptionDetails(error)}`, 'debug');
    log(`${operation} failed (HTTP ${response.status})`, 'error');
    throw error;
  }
  log(`${operation} completed (HTTP ${response.status})`, 'info');
  log(`${operation} completed in ${Date.now() - started}ms`, 'debug');
  return body.data;
}

export function departuresPath(from: string, to?: string): string {
  const filter = to ? `&calling_at=${encodeURIComponent(to)}` : '';
  return `/departures/${encodeURIComponent(from)}?limit=20${filter}`;
}

export async function departures(from: string, to?: string, network: Network = 'gb'): Promise<Row[]> {
  return toRows(await get<Departure[]>('Departures', departuresPath(from, to), network));
}

export function recentDeparturesPath(from: string, to: string | undefined, now: number, network: Network = 'gb'): string {
  const { timeZone } = networks[network];
  const localTime = new Intl.DateTimeFormat('en-GB', {
    timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format;
  const localDate = new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format;
  const start = now - 60 * 60_000;
  const fromTime = localDate(start) === localDate(now) ? localTime(start) : '00:00';
  const filter = to ? `&calling_at=${encodeURIComponent(to)}` : '';
  return `/departures/${encodeURIComponent(from)}?limit=100${filter}&from_time=${encodeURIComponent(fromTime)}&to_time=${encodeURIComponent(localTime(now))}`;
}

export async function recentDepartures(from: string, to?: string, network: Network = 'gb'): Promise<Row[]> {
  const now = Date.now();
  const data = await get<Departure[]>('Earlier departures', recentDeparturesPath(from, to, now, network), network);
  return data
    .filter(isPublicService)
    .filter((d) => d.departs.estimate.type === 'actual' &&
      Date.parse(d.departs.estimate.at) >= now - 60 * 60_000 &&
      Date.parse(d.departs.estimate.at) <= now)
    .sort((a, b) => {
      if (a.departs.estimate.type !== 'actual' || b.departs.estimate.type !== 'actual') {
        return 0;
      }
      return Date.parse(b.departs.estimate.at) - Date.parse(a.departs.estimate.at);
    })
    .slice(0, 5)
    .map(toRow);
}

export async function searchStations(query: string, cancel?: AbortSignal, network: Network = 'gb'): Promise<Station[]> {
  const data = await get<{ matches: { type: string; crs: string | null; name: string }[] }>(
    'Station search',
    `/stations?q=${encodeURIComponent(query)}`,
    network,
    cancel,
  );
  return data.matches.flatMap(({ type, crs, name }) => type === 'station' && crs ? [{ crs, name }] : []);
}

/** Where the train was last reported. Not a live GPS position. */
export async function position(trainId: string, network: Network = 'gb'): Promise<string> {
  const runs = await get<{ progress: Progress }[]>('Train position', `/train?train_id=${encodeURIComponent(trainId)}`, network);
  return describeProgress(runs[0]?.progress);
}
