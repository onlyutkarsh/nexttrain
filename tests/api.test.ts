import { strict as assert } from 'node:assert';
import { once } from 'node:events';
import { ClientRequest, createServer, get as httpGet, IncomingMessage, ServerResponse } from 'node:http';
import https = require('node:https');
import { test } from 'node:test';
import { boardHtml } from '../src/board';
import { Departure, departures, departuresPath, describeProgress, position, recentDepartures, recentDeparturesPath, remember, Route, searchStations, setLog, summarise, toRows } from '../src/api';

const train = (over: Partial<Departure> = {}, estimate: Departure['departs']['estimate'] = { type: 'forecast', at: '2026-12-22T17:42:00+00:00' }, delay = 0): Departure => ({
  service_class: 'passenger',
  destination: { type: 'station', crs: 'ORP', name: 'Orpington' },
  departs: { scheduled: '2026-12-22T17:42:00+00:00', estimate, delay_minutes: delay },
  platform: { type: 'known', number: '4' },
  calling_points: [{ station: { type: 'station', crs: 'ORP', name: 'Orpington' }, time: { scheduled: '2026-12-22T18:00:00+00:00', estimate: { type: 'forecast', at: '2026-12-22T18:03:00+00:00' }, delay_minutes: 3 } }],
  advertised: true,
  ...over,
});

test('builds the departures request', () => {
  assert.equal(departuresPath('CST', 'ORP'), '/departures/CST?limit=20&calling_at=ORP');
  assert.equal(departuresPath('CST'), '/departures/CST?limit=20');
});

test('paginates upcoming departures using available capacity', () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({ ...toRows([train()])[0], key: `train-${i}` }));
  const first = boardHtml({ title: 'Departures', rows, positions: new Map(), historyControl: true, pageSize: 8 });
  const second = boardHtml({ title: 'Departures', rows, positions: new Map(), historyControl: true, pageSize: 8, page: 1 });
  assert.deepEqual([...first.matchAll(/data-key="train-(\d+)"/g)].map(m => Number(m[1])), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual([...second.matchAll(/data-key="train-(\d+)"/g)].map(m => Number(m[1])), [8, 9, 10, 11, 12, 13, 14, 15]);
  assert.match(first, /data-page="-1">&larr; Show earlier/);
  assert.match(second, /data-page="2">Show later/);
  assert.doesNotMatch(first, /class="departures"/);
});

test('paginates past departures independently and keeps the live ticker off history', () => {
  const rows = toRows([train()]);
  const historical = [{ ...rows[0], key: 'newest' }, { ...rows[0], key: 'middle' }, { ...rows[0], key: 'oldest' }];
  const recent = boardHtml({ title: 'Departures', rows, historyRows: historical, positions: new Map(),
    historyControl: true, page: -1, pageSize: 2 });
  const older = boardHtml({ title: 'Departures', rows, historyRows: historical, positions: new Map(),
    historyControl: true, page: -2, pageSize: 2 });
  assert.ok(recent.indexOf('data-key="middle"') < recent.indexOf('data-key="newest"'));
  assert.doesNotMatch(recent, /data-key="oldest"|<span class="tick">/);
  assert.match(older, /data-key="oldest" data-history="true"/);
  assert.match(older, /disabled>&larr; Show earlier/);
  assert.match(older, /data-page="-1">Show later/);
});

test('uses a bounded London-time history window, including at midnight', () => {
  assert.equal(recentDeparturesPath('CST', 'ORP', Date.parse('2026-12-23T09:30:00Z')), '/departures/CST?limit=100&calling_at=ORP&from_time=08%3A30&to_time=09%3A30');
  assert.equal(recentDeparturesPath('CST', undefined, Date.parse('2026-12-23T00:15:00Z')), '/departures/CST?limit=100&from_time=00%3A00&to_time=00%3A15');
  assert.match(recentDeparturesPath('CST', undefined, Date.parse('2026-07-01T10:00:00Z')), /from_time=10%3A00&to_time=11%3A00/);
});

test('uses Pacific time for Bay Area history and the board clock', () => {
  const path = (iso: string) => recentDeparturesPath('CT:PLACE_MLBR', undefined, Date.parse(iso), 'bay_area');
  assert.match(path('2026-12-23T08:15:00Z'), /from_time=00%3A00&to_time=00%3A15/);
  assert.match(path('2026-07-01T17:30:00Z'), /from_time=09%3A30&to_time=10%3A30/);
  const html = boardHtml({ network: 'bay_area', title: 'Millbrae', rows: [], positions: new Map() });
  assert.match(html, /America\/Los_Angeles/);
  assert.match(html, /511\.org/);
  assert.doesNotMatch(html, /Network Rail|Europe\/London/);
});

test('shows an on time train', () => {
  assert.deepEqual(summarise(toRows([train()]), 'Orpington'), { text: '17:42 Orpington  Plat 4  On time', state: 'ontime' });
});

test('shows the next train report between destination and platform, outside the ticker', () => {
  const rows = toRows([train({}, { type: 'cancelled' }), train()]);
  rows[1].trainId = 'next';
  const positions = new Map([['next', 'Last seen: left A & B 17:40']]);
  const html = boardHtml({ title: 'Departures', rows, positions });
  assert.match(html, /Cancelled<\/span><\/div><div class="row train"/);
  assert.match(html, /Orpington<\/span><span class="report"[^>]*>Last seen: left A &amp; B 17:40<\/span>\s*<span>Plat 4<\/span>/);
  assert.ok(html.includes('<span class="tick">Calling at: Orpington</span>'));
});

test('shows the expected time when late', () => {
  const late = train({}, { type: 'forecast', at: '2026-12-22T17:51:00+00:00' }, 9);
  assert.equal(summarise(toRows([late]), 'Orpington').text, '$(warning) 17:42 Orpington  Plat 4  9 min late (17:51)');
});

test('points at the next train after a cancellation', () => {
  const rows = toRows([train({}, { type: 'cancelled' }), train()]);
  assert.deepEqual(summarise(rows, 'Orpington'), { text: '$(circle-slash) 17:42 cancelled, next 17:42', state: 'cancelled' });
});

test('hides departed, freight and unadvertised trains', () => {
  const rows = toRows([
    train({}, { type: 'actual', at: '2026-12-22T17:42:00+00:00' }),
    train({ service_class: 'freight' }),
    train({ service_class: 'empty_stock' }),
    train({ advertised: false }),
  ]);
  assert.equal(rows.length, 0);
});

test('does not claim on time without live information', () => {
  const rows = toRows([train({}, { type: 'no_information' })]);
  assert.equal(rows[0].status, 'Scheduled');
  assert.equal(summarise(rows, '').state, 'ok');
  assert.equal(summarise([], '').state, 'ok');
});

test('remembers recent routes, newest first, without repeats', () => {
  const route = (from: string, to: string): Route => ({ from: { crs: from, name: from }, to: { crs: to, name: to } });
  const names = (list: Route[]) => list.map((r) => `${r.from.crs}-${r.to?.crs}`);
  let history = remember([], route('ORP', 'LBG'));
  history = remember(history, route('LBG', 'ORP'), route('ORP', 'LBG'));
  assert.deepEqual(names(history), ['LBG-ORP', 'ORP-LBG']);
  for (const to of ['CST', 'CHX', 'STP']) history = remember(history, route('ORP', to));
  assert.deepEqual(names(history), ['ORP-STP', 'ORP-CHX', 'ORP-CST', 'LBG-ORP']);
});

test('treats legacy routes as GB and keeps different networks distinct', () => {
  const legacy = { from: { crs: 'ABC', name: 'Example' } };
  const gb: Route = { ...legacy, network: 'gb' };
  const bay: Route = { ...legacy, network: 'bay_area' };
  assert.deepEqual(remember([legacy, bay], gb), [gb, bay]);
});

test('lists each stop with its expected time', () => {
  assert.deepEqual(toRows([train()])[0].stops, [{ name: 'Orpington', time: '18:00 exp 18:03' }]);
});

test('describes where the train was last reported', () => {
  const last_report = { location: { type: 'station' as const, crs: 'CFD', name: 'Chelsfield' }, at: '2026-12-23T08:17:00+00:00', event: 'departure' as const, delay_minutes: 1 };
  assert.equal(describeProgress({ type: 'running', last_report }), 'Last seen: left Chelsfield 08:17, 1 min late');
  assert.equal(describeProgress({ type: 'not_started' }), 'Not started yet');
});

test('station search HTTPS transport', async (t) => {
  let respond: (request: IncomingMessage, response: ServerResponse) => void = () => {};
  const server = createServer((request, response) => respond(request, response));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve, reject) => {
    server.closeAllConnections();
    server.close((error) => error ? reject(error) : resolve());
    setLog(() => {});
  }));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const requests: ClientRequest[] = [];
  t.mock.method(https, 'get', (
    url: string,
    options: https.RequestOptions,
    callback: (response: IncomingMessage) => void,
  ) => {
    const target = new URL(url);
    assert.equal(target.origin, 'https://api.traini.ac');
    const request = httpGet(
      `http://127.0.0.1:${address.port}${target.pathname}${target.search}`,
      options,
      callback,
    );
    requests.push(request);
    return request;
  });

  const logs: string[] = [];
  setLog((line, level) => logs.push(`${level}: ${line}`));
  await t.test('uses the Bay Area network across search, departures, history and position', async () => {
    const station = { crs: 'BA:901509', name: '16th Street / Mission' };
    const paths: string[] = [];
    respond = (request, response) => {
      const url = new URL(request.url ?? '', 'http://localhost');
      assert.equal(url.searchParams.get('network'), 'bay_area');
      paths.push(url.pathname);
      let data: unknown = [];
      if (url.pathname === '/v1/stations') {
        data = { matches: [{ type: 'station', ...station }] };
      } else if (url.pathname === '/v1/train') {
        assert.equal(url.searchParams.get('train_id'), 'BA:1965241');
        data = [{ progress: { type: 'not_started' } }];
      } else {
        assert.equal(url.searchParams.get('calling_at'), station.crs);
      }
      response.end(JSON.stringify({ type: 'ok', data }));
    };
    assert.deepEqual(await searchStations('mission', undefined, 'bay_area'), [station]);
    await departures('CT:PLACE_MLBR', station.crs, 'bay_area');
    await recentDepartures('CT:PLACE_MLBR', station.crs, 'bay_area');
    assert.equal(await position('BA:1965241', 'bay_area'), 'Not started yet');
    assert.deepEqual(paths, ['/v1/stations', '/v1/departures/CT%3APLACE_MLBR', '/v1/departures/CT%3APLACE_MLBR', '/v1/train']);
  });
  await t.test('returns only recent actual departures, newest first', async () => {
    const now = Date.now();
    const at = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
    respond = (request, response) => {
      assert.match(request.url ?? '', /calling_at=ORP/);
      response.end(JSON.stringify({ type: 'ok', data: [
        train({}, { type: 'actual', at: at(10) }),
        train({}, { type: 'actual', at: at(2) }),
        train({}, { type: 'actual', at: at(61) }),
        train(),
        train({ advertised: false }, { type: 'actual', at: at(1) }),
        train({ service_class: 'freight' }, { type: 'actual', at: at(1) }),
        train({ service_class: 'empty_stock' }, { type: 'actual', at: at(1) }),
      ] }));
    };
    const rows = await recentDepartures('CST', 'ORP');
    assert.deepEqual(rows.map((row) => row.status), [`Departed ${at(2).slice(11, 16)}`, `Departed ${at(10).slice(11, 16)}`]);
    assert.ok(rows.every((row) => row.departed));
  });
  await t.test('returns stations without logging the URL or using global fetch', async (t) => {
    t.mock.method(globalThis, 'fetch', () => { throw new Error('Must not use global fetch'); });
    respond = (request, response) => {
      assert.equal(request.url, '/v1/stations?q=London%20Bridge');
      response.end(JSON.stringify({ type: 'ok', data: { matches: [
        { type: 'station', crs: 'LBG', name: 'London Bridge' },
        { type: 'station', crs: null, name: 'Missing code' },
        { type: 'location', crs: null, name: 'London Bridge Junction' },
      ] } }));
    };
    assert.deepEqual(await searchStations('London Bridge'), [{ crs: 'LBG', name: 'London Bridge' }]);
    assert.ok(logs.includes('info: Station search completed (HTTP 200)'));
    assert.match(logs.join('\n'), /debug: Station search completed in \d+ms/);
    assert.doesNotMatch(logs.join('\n'), /https?:\/\//);
  });

  await t.test('surfaces API errors', async () => {
    respond = (_request, response) => {
      response.writeHead(400);
      response.end(JSON.stringify({ type: 'error', error: { message: 'Invalid query' } }));
    };
    await assert.rejects(searchStations('orp'), /Invalid query/);
    assert.match(logs.at(-2) ?? '', /^debug: Station search exception:\nError: Invalid query\n/);
    assert.equal(logs.at(-1), 'error: Station search failed (HTTP 400)');
  });

  await t.test('surfaces non-JSON responses', async () => {
    respond = (_request, response) => {
      response.writeHead(502);
      response.end('Bad Gateway');
    };
    await assert.rejects(searchStations('orp'), /invalid JSON \(HTTP 502\)/);
    assert.equal(logs.at(-1), 'error: Station search: invalid JSON (HTTP 502)');
  });

  for (const phase of ['headers', 'body']) {
    await t.test(`times out and destroys requests stalled at ${phase}`, async (t) => {
      respond = (_request, response) => {
        if (phase === 'body') {
          response.writeHead(200);
          response.flushHeaders();
          response.write('{"type":"ok",');
        }
      };
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const received = once(server, 'request');
      const pending = assert.rejects(searchStations('orp'), /timed out after 15000ms/);
      const receivedHeaders = phase === 'body' ? once(requests[requests.length - 1], 'response') : undefined;
      await received;
      await receivedHeaders;
      t.mock.timers.tick(15_000);
      await pending;
      assert.match(logs.at(-2) ?? '', /^debug: Station search exception:\nError: Train service request timed out/);
      assert.doesNotMatch(logs.at(-2) ?? '', /https?:\/\//);
      assert.match(logs.at(-1) ?? '', /^error: Station search failed after \d+ms \(ETIMEDOUT\)$/);
      assert.equal(requests[requests.length - 1].destroyed, true);
    });
  }

  await t.test('cancels the underlying request when typing changes', async () => {
    const before = logs.length;
    respond = () => {};
    const controller = new AbortController();
    const received = once(server, 'request');
    const pending = assert.rejects(searchStations('orp', controller.signal), /aborted/i);
    await received;
    controller.abort();
    await pending;
    assert.equal(logs.length, before);
    assert.equal(requests[requests.length - 1].destroyed, true);
  });
});
