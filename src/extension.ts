import * as vscode from 'vscode';
import { departures, Network, networks, position, recentDepartures, Row, remember, Route, sameRoute, searchStations, setLog, Station, summarise } from './api';
import { boardHtml, DEFAULT_PAGE_SIZE, lastPage, MAX_PAGE_SIZE, nextTrain } from './board';

const ROUTE_KEY = 'nextTrain.route';
const HISTORY_KEY = 'nextTrain.history';
const REFRESH_MS = 60_000;
const BOARD_CACHE_MS = 30_000;

export function activate(context: vscode.ExtensionContext) {
  context.globalState.setKeysForSync([ROUTE_KEY, HISTORY_KEY]);
  const output = vscode.window.createOutputChannel('Next Train', { log: true });
  context.subscriptions.push(output);
  output.info('Next Train extension activated');
  setLog((line, level) => output[level](line));

  const route = () => context.globalState.get<Route>(ROUTE_KEY);

  const main = vscode.window.createStatusBarItem('nextTrain.main', vscode.StatusBarAlignment.Left);
  main.name = 'Next Train';
  main.command = 'nextTrain.showBoard';
  let view: vscode.WebviewView | undefined;
  let generation = 0;
  let page = 0;
  let pageSize = DEFAULT_PAGE_SIZE;
  let historyRows: Row[] = [];
  let historyAt = 0;
  let historyError: string | undefined;
  let historyLoading = false;
  let historyGeneration = 0;
  let loading: Route | undefined;
  let loaded: Route | undefined;
  let latest: { rows: Row[]; failure?: string; at: number } = { rows: [], at: 0 };
  let expanded: { key: string; history: boolean } | undefined;
  const positions = new Map<string, string>();
  let timer: NodeJS.Timeout | undefined;
  context.subscriptions.push({ dispose: () => clearTimeout(timer) });

  const title = (r: Route) => `${r.from.name} to ${r.to?.name ?? 'Anywhere'}`;

  async function setRoute(next: Route) {
    const previous = route();
    if (previous && sameRoute(previous, next)) {
      page = 0;
      expanded = undefined;
      render();
      return refresh();
    }
    const history = context.globalState.get<Route[]>(HISTORY_KEY, []);
    await context.globalState.update(HISTORY_KEY, remember(history, next, previous));
    await context.globalState.update(ROUTE_KEY, next);
    expanded = undefined;
    page = 0;
    historyGeneration++;
    historyRows = [];
    historyAt = 0;
    historyError = undefined;
    historyLoading = false;
    loaded = undefined;
    latest = { rows: [], at: 0 };
    positions.clear();
    render();
    await refresh();
  }

  async function refresh(force = false) {
    const saved = route();
    await Promise.all([
      refreshUpcoming(saved, force),
      saved && page < 0 ? loadHistory(saved, force) : undefined,
    ]);
  }

  async function refreshUpcoming(saved: Route | undefined, force: boolean) {
    if (saved && loading && sameRoute(saved, loading)) {
      return;
    }
    if (!force && saved && !loading && loaded && sameRoute(saved, loaded) && Date.now() - latest.at < BOARD_CACHE_MS) {
      await locate(nextTrain(latest.rows));
      return;
    }
    const current = ++generation;
    loading = saved;
    if (saved && (!loaded || !sameRoute(saved, loaded))) {
      main.text = '$(loading~spin) Loading trains';
      main.tooltip = title(saved);
      main.color = undefined;
    }
    let rows: Awaited<ReturnType<typeof departures>> = [];
    let failure: string | undefined;
    if (saved) {
      try {
        rows = await departures(saved.from.crs, saved.to?.crs, saved.network);
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error);
      }
    }
    if (current !== generation) {
      return; // a newer refresh has started
    }
    loading = undefined;
    loaded = failure ? undefined : saved;
    latest = { rows, failure, at: Date.now() };
    if (page >= 0) {
      page = Math.min(page, lastPage(rows, pageSize));
    }
    positions.clear();
    // Count from this refresh, so the time shown on the board is when the next one really happens.
    // If the window is in the background then, nothing runs until it is focused again.
    const updatedAt = latest.at;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (vscode.window.state.focused) {
        void refresh(true);
      }
    }, REFRESH_MS);

    main.color = undefined;
    if (!saved) {
      main.text = 'Set train route';
      main.tooltip = 'Choose your stations';
    } else if (failure) {
      main.text = '$(warning) Trains unavailable';
      main.tooltip = failure;
    } else {
      const line = summarise(rows, saved.to?.name ?? '');
      main.text = line.text;
      const { label, timeZone } = networks[saved.network ?? 'gb'];
      main.tooltip = `${title(saved)}\n${label} · Updated ${new Date(updatedAt).toLocaleTimeString('en-GB', { timeZone })}`;
      if (line.state !== 'ok') {
        main.color = new vscode.ThemeColor(`nextTrain.${line.state}`);
      }
    }
    main.show();

    render();
    await Promise.all([locate(nextTrain(rows)), locate(!expanded?.history ? rows.find((r) => r.key === expanded?.key) : undefined)]);
  }

  function render() {
    if (!view) {
      return;
    }
    const saved = route();
    view.webview.html = boardHtml({
      title: saved ? title(saved) : 'Departures',
      network: saved?.network,
      from: saved?.from.name,
      rows: latest.rows,
      page,
      pageSize,
      historyRows,
      historyError,
      historyControl: Boolean(saved && latest.at),
      historyLoading: historyLoading && !historyRows.length,
      message: !saved ? 'Run "Trains: Find Trains" to choose your stations.'
        : latest.at ? latest.failure : 'Loading trains...',
      refreshed: saved && latest.at ? { at: latest.at, next: latest.at + REFRESH_MS } : undefined,
      expanded,
      positions,
    });
  }

  async function loadHistory(saved: Route, force: boolean) {
    if (historyLoading || (!force && historyAt && Date.now() - historyAt < REFRESH_MS)) {
      return;
    }
    const current = ++historyGeneration;
    historyError = undefined;
    historyLoading = true;
    try {
      const rows = await recentDepartures(saved.from.crs, saved.to?.crs, saved.network);
      if (current === historyGeneration) {
        historyRows = rows;
      }
    } catch (error) {
      if (current === historyGeneration) {
        historyRows = [];
        historyError = `Earlier departures unavailable: ${error instanceof Error ? error.message : String(error)}`;
      }
    } finally {
      if (current === historyGeneration) {
        historyAt = Date.now();
        historyLoading = false;
        if (page < 0) {
          page = Math.max(page, -1 - lastPage(historyRows, pageSize));
          if (expanded?.history && !historyRows.some((row) => row.key === expanded?.key)) {
            expanded = undefined;
          }
          render();
        }
      }
    }
  }

  async function locate(row: Row | undefined) {
    const id = row?.trainId;
    if (!id || !view || positions.has(id)) {
      return;
    }
    const current = generation;
    positions.set(id, 'Finding the train...');
    let found: string;
    try {
      found = await position(id, loaded?.network);
    } catch (error) {
      found = `Position unavailable: ${error instanceof Error ? error.message : String(error)}`;
    }
    if (current === generation) {
      positions.set(id, found);
      if (row === nextTrain(latest.rows) || (!expanded?.history && row?.key === expanded?.key)) {
        render();
      }
    }
  }

  /** Offers recently used routes first, then a station search. */
  async function findTrains() {
    const saved = route();
    const recent = context.globalState
      .get<Route[]>(HISTORY_KEY, [])
      .filter((r) => !saved || !sameRoute(r, saved))
      .slice(0, 3);
    type Choice = vscode.QuickPickItem & ({ route: Route } | { network: Network });
    const picked = await vscode.window.showQuickPick<Choice>([
      ...recent.map((r) => ({ label: `$(history) ${title(r)}`, description: networks[r.network ?? 'gb'].label, route: r })),
      { label: networks.gb.label, description: 'National Rail', network: 'gb' },
      { label: networks.bay_area.label, description: 'Caltrain and BART', network: 'bay_area' },
    ], { title: 'Find Trains', placeHolder: recent.length ? 'Choose a recent route or rail network' : 'Choose a rail network' });
    if (!picked) {
      return;
    }
    let chosen: Route;
    if ('route' in picked) {
      chosen = picked.route;
    } else {
      const { network } = picked;
      const from = await pickStation('From which station?', network);
      if (!from?.station) {
        return;
      }
      const to = await pickStation('To which station?', network, true, from.station.crs);
      if (!to) {
        return;
      }
      chosen = { network, from: from.station, to: to.station };
    }
    await vscode.commands.executeCommand('nextTrain.board.focus');
    await setRoute(chosen);
  }

  context.subscriptions.push(
    main,
    vscode.window.registerWebviewViewProvider('nextTrain.board', {
      resolveWebviewView(resolved) {
        view = resolved;
        resolved.webview.options = { enableScripts: true };
        resolved.webview.onDidReceiveMessage(async (message: { toggle?: string; history?: boolean; page?: number; capacity?: number; basedOn?: number }) => {
          if (message.basedOn === pageSize && typeof message.capacity === 'number' &&
              Number.isInteger(message.capacity) && message.capacity >= 1 && message.capacity <= MAX_PAGE_SIZE &&
              message.capacity !== pageSize) {
            page = page < 0
              ? -1 - Math.floor((-page - 1) * pageSize / message.capacity)
              : Math.floor(page * pageSize / message.capacity);
            pageSize = message.capacity;
            render();
            return;
          }
          if (message.page === -1 && page === 0) {
            const saved = route();
            if (saved && latest.at) {
              page = -1;
              expanded = undefined;
              const pending = loadHistory(saved, false);
              render();
              await pending;
            }
            return;
          }
          if (typeof message.page === 'number' && Number.isInteger(message.page) &&
              (message.page === page - 1 || message.page === page + 1) &&
              message.page >= -Math.max(1, Math.ceil(historyRows.length / pageSize)) &&
              message.page <= lastPage(latest.rows, pageSize)) {
            page = message.page;
            expanded = undefined;
            render();
            return;
          }
          if (!message.toggle) {
            return;
          }
          const history = message.history === true;
          expanded = expanded?.key === message.toggle && expanded.history === history ? undefined : { key: message.toggle, history };
          const lookup = history ? undefined : locate(latest.rows.find((r) => r.key === expanded?.key));
          render();
          await lookup;
        });
        resolved.onDidDispose(() => (view = undefined));
        render();
        void refresh();
      },
    }),
    vscode.commands.registerCommand('nextTrain.showBoard', async () => {
      if (!route()) {
        return findTrains();
      }
      await vscode.commands.executeCommand('nextTrain.board.focus');
      await refresh();
    }),
    vscode.commands.registerCommand('nextTrain.findTrains', findTrains),
    vscode.commands.registerCommand('nextTrain.showLogs', () => {
      output.show(true);
    }),
    vscode.commands.registerCommand('nextTrain.refresh', () => refresh(true)),
    vscode.commands.registerCommand('nextTrain.swap', async () => {
      const saved = route();
      if (saved?.to) {
        await setRoute({ ...saved, from: saved.to, to: saved.from });
      }
    }),
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused) {
        void refresh();
      }
    }),
  );

  void refresh();
}

/** Searches stations as you type. Resolves to undefined if dismissed; "Anywhere" has no station. */
function pickStation(
  title: string,
  network: Network,
  allowAnywhere = false,
  exclude?: string,
): Promise<{ station?: Station } | undefined> {
  type Item = vscode.QuickPickItem & { station?: Station };
  const picker = vscode.window.createQuickPick<Item>();
  picker.title = `${networks[network].label}: ${title}`;
  picker.placeholder = 'Type a station name or code';
  picker.matchOnDescription = true;
  const anywhere: Item[] = allowAnywhere ? [{ label: 'Anywhere', alwaysShow: true }] : [];
  const hint: Item[] = [{ label: 'Type at least 3 letters to search', alwaysShow: true }, ...anywhere];
  picker.items = hint;

  return new Promise((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    let request: AbortController | undefined;
    const note = (label: string, detail?: string): Item[] => [{ label, detail, alwaysShow: true }, ...anywhere];
    picker.onDidChangeValue((value) => {
      // Debounce: search once typing pauses, and drop any search already running.
      clearTimeout(timer);
      request?.abort();
      request = undefined;
      picker.busy = false;
      const query = value.trim();
      if (query.length < 3) {
        picker.items = hint;
        return;
      }
      picker.items = note('$(loading~spin) Searching...');
      timer = setTimeout(async () => {
        const current = (request = new AbortController());
        picker.busy = true;
        let items: Item[];
        try {
          const stations = await searchStations(query, current.signal, network);
          const matches = stations
            .filter((s) => s.crs !== exclude)
            .map((station) => ({ label: station.name, description: station.crs, station, alwaysShow: true }));
          items = matches.length ? [...matches, ...anywhere] : note('No stations found');
        } catch (error) {
          if (current.signal.aborted) {
            return;
          }
          items = note('Station search failed', error instanceof Error ? error.message : String(error));
        }
        if (current === request) {
          picker.items = items;
          picker.busy = false;
        }
      }, 400);
    });
    picker.onDidAccept(() => {
      const item = picker.selectedItems[0];
      if (item && (item.station || item.label === 'Anywhere')) {
        resolve({ station: item.station });
        picker.hide();
      }
    });
    picker.onDidHide(() => {
      clearTimeout(timer);
      request?.abort();
      request = undefined;
      resolve(undefined);
      picker.dispose();
    });
    picker.show();
  });
}

export function deactivate() {}
