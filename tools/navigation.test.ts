// SPDX-License-Identifier: Apache-2.0
import {afterEach, expect, test} from 'bun:test';
import type {Trace} from '../third_party/src/perfetto/ui/src/public/trace';
import {
  closeSecondaryPane,
  isOverviewCollapsed,
  markExample,
  navigate,
  overviewRoute,
  overviewSubpage,
  resetNavigationForTesting,
  restoreLayout,
  saveLayout,
  setOverviewCollapsed,
  traceHref,
} from '../third_party/overlays/perfetto/ui/src/plugins/dev.agentprof.Agentprof/navigation.ts';
import {traceState} from '../third_party/overlays/perfetto/ui/src/core/embedder/agentprof_view_state.ts';

function fakeTrace(options?: {
  engineId?: string;
  page?: string;
  subpage?: string;
  cacheKey?: string;
  cachedUuid?: string;
  split?: boolean;
}) {
  const navigated: string[] = [];
  let redraws = 0;
  let page = options?.page ?? '/agentprof';
  let subpage = options?.subpage ?? '';
  const trace = {
    engine: {engineId: options?.engineId ?? 'engine-1'},
    traceInfo: {
      cached: Boolean(options?.cachedUuid),
      uuid: options?.cachedUuid ?? 'uuid-1',
    },
    settings: {
      get: (id: string) =>
        id === 'splitSecondaryPages'
          ? {get: () => options?.split ?? true}
          : undefined,
    },
    raf: {
      scheduleFullRedraw: () => {
        redraws++;
      },
    },
    getCurrentRoute: () => ({
      page,
      subpage,
      args: options?.cacheKey ? {local_cache_key: options.cacheKey} : {},
    }),
    navigate: (href: string) => {
      navigated.push(href);
      const path = href.replace(/^#!/, '').split('?')[0] ?? '';
      const slash = path.indexOf('/', 1);
      page = slash > 0 ? path.slice(0, slash) : path;
      subpage = slash > 0 ? path.slice(slash) : '';
    },
  } as unknown as Trace;
  return {
    trace,
    navigated,
    getRedraws: () => redraws,
    setRoute: (nextPage: string, nextSubpage = '') => {
      page = nextPage;
      subpage = nextSubpage;
    },
  };
}

afterEach(() => {
  resetNavigationForTesting();
});

test('traceHref preserves example route IDs and cached trace keys without empty-key rewrites', () => {
  const {trace: exampleTrace} = fakeTrace({engineId: 'ex-1'});
  markExample(exampleTrace, 'codex');
  expect(traceHref(exampleTrace, '/viewer')).toBe(
    '#!/viewer?agentprof_example=codex',
  );

  const {trace: cachedTrace} = fakeTrace({
    engineId: 'cached-1',
    cachedUuid: 'abc-123',
  });
  expect(traceHref(cachedTrace, '/info')).toBe(
    '#!/info?local_cache_key=abc-123',
  );
});

test('overviewSubpage preserves the active tab across secondary-pane opens and closes', () => {
  const {trace, navigated, setRoute} = fakeTrace();
  expect(overviewSubpage(trace, '/turns')).toBe('/turns');
  expect(overviewRoute(trace)).toBe('/agentprof/turns');

  // Opening Timeline in the secondary pane keeps the Overview pane on /turns.
  setRoute('/viewer', '');
  expect(overviewSubpage(trace, '')).toBe('/turns');

  // Closing the secondary pane returns to the remembered Overview subpage.
  closeSecondaryPane(trace);
  expect(navigated.at(-1)).toBe('#!/agentprof/turns');
});

test('inference subpages survive split timeline navigation and retain the example ID', () => {
  const {trace, navigated, setRoute} = fakeTrace();
  markExample(trace, 'glimmer');
  navigate(trace, '/agentprof/inference/steps');
  expect(navigated.at(-1)).toBe('#!/agentprof/inference/steps?agentprof_example=glimmer');
  setRoute('/viewer');
  expect(overviewSubpage(trace)).toBe('/inference/steps');
  navigate(trace, '/agentprof/inference/accelerator');
  expect(navigated).toHaveLength(1);
  closeSecondaryPane(trace);
  expect(navigated.at(-1)).toBe('#!/agentprof/inference/accelerator?agentprof_example=glimmer');
});

test('switching Overview tabs while a split secondary pane is open keeps the secondary pane open', () => {
  const {trace, navigated, getRedraws} = fakeTrace({page: '/viewer'});
  navigate(trace, '/agentprof/tools');

  expect(navigated).toEqual([]);
  expect(getRedraws()).toBe(1);
  expect(overviewRoute(trace)).toBe('/agentprof/tools');
  expect(isOverviewCollapsed()).toBe(false);
});

test('closeSecondaryPane returns to Timeline or re-expands Overview without splitting Welcome', () => {
  const {trace, navigated, setRoute} = fakeTrace({
    page: '/settings',
    cacheKey: 'trace-uuid',
  });
  setOverviewCollapsed(true);
  closeSecondaryPane(trace);

  expect(navigated).toEqual(['#!/viewer?local_cache_key=trace-uuid']);
  expect(isOverviewCollapsed()).toBe(true);

  // Closing Timeline itself while collapsed re-expands Overview rather than
  // opening the Welcome page in split screen.
  setRoute('/viewer', '');
  closeSecondaryPane(trace);
  expect(navigated.at(-1)).toBe('#!/agentprof?local_cache_key=trace-uuid');
  expect(isOverviewCollapsed()).toBe(false);
});

test('restored layout survives temporary bare initial-route redraws before opening split view', () => {
  const {trace, setRoute} = fakeTrace({engineId: 'reloaded-1', page: '/agentprof', subpage: ''});
  const state = traceState(trace);
  state.write('agentprof.layout.route', '/agentprof/turns');
  state.write('agentprof.layout.collapsed', true);

  restoreLayout(trace);
  expect(isOverviewCollapsed()).toBe(true);
  expect(overviewRoute(trace)).toBe('/agentprof/turns');

  // Perfetto navigates to the bare initialPage (/agentprof) while loading the
  // minimap and before openWithUiState / restoreWhenOpen navigates to /viewer.
  // Multiple Overview redraws during that window must not clobber the restored
  // subpage or overwrite saved layout state.
  for (let i = 0; i < 3; i++) {
    expect(overviewSubpage(trace, '')).toBe('/turns');
    saveLayout(trace);
    expect(overviewRoute(trace)).toBe('/agentprof/turns');
    expect(state.read('agentprof.layout.route')).toBe('/agentprof/turns');
  }

  // Once restore finishes and opens /viewer in split view, the saved tab stays active.
  setRoute('/viewer', '');
  expect(overviewSubpage(trace, '')).toBe('/turns');
  saveLayout(trace);
  expect(state.read('agentprof.layout.route')).toBe('/agentprof/turns');
  expect(isOverviewCollapsed()).toBe(true);

  // Explicit tab navigation back to Summary still works normally.
  navigate(trace, '/agentprof/summary');
  expect(overviewRoute(trace)).toBe('/agentprof/summary');
  expect(overviewSubpage(trace, '')).toBe('/summary');
  expect(isOverviewCollapsed()).toBe(false);
});

test('restored layout survives the initial route after the timeline was shown', () => {
  const {trace, setRoute} = fakeTrace({engineId: 'reloaded-3', page: '/viewer', subpage: ''});
  const state = traceState(trace);
  state.write('agentprof.layout.route', '/agentprof/context');
  restoreLayout(trace);

  // The saved page is shown while the trace loads. Perfetto then goes to its
  // initial page, and back once loading ends. A slow browser redraws in between.
  for (const page of ['/viewer', '/agentprof', '/agentprof', '/agentprof', '/viewer']) {
    setRoute(page, '');
    expect(overviewSubpage(trace, '')).toBe('/context');
    saveLayout(trace);
    expect(state.read('agentprof.layout.route')).toBe('/agentprof/context');
  }
});

test('explicit navigation or subpage clears pending restored route so bare /agentprof resets to Summary', () => {
  const {trace, setRoute} = fakeTrace({engineId: 'reloaded-2', page: '/agentprof', subpage: ''});
  traceState(trace).write('agentprof.layout.route', '/agentprof/context');
  restoreLayout(trace);

  // Temporary bare initial route keeps /context.
  expect(overviewSubpage(trace, '')).toBe('/context');

  // Restoring onto the explicit subpage clears the pending flag.
  setRoute('/agentprof', '/context');
  expect(overviewSubpage(trace, '/context')).toBe('/context');

  // Later navigating back to bare /agentprof (e.g. browser Back) returns Summary.
  setRoute('/agentprof', '');
  expect(overviewSubpage(trace, '')).toBe('');
  expect(overviewRoute(trace)).toBe('/agentprof');
});
