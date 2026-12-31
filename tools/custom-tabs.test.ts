// SPDX-License-Identifier: Apache-2.0
// Covers the custom-tab store, query execution, and the pure formatting /
// filtering helpers. The Intelletto tool registrations themselves are
// exercised by the UI typecheck and the built UI: importing
// intelletto_tools.ts here would require resolving the 'zod' package
// from the overlay source tree, which Bun cannot do (it lives in the
// Perfetto checkout's node_modules, reachable only through the
// symlinked checkout layout used by the Vite build).
import {expect, test} from 'bun:test';
import {
  computeCustomDelta,
  executeCustomCardQuery,
  formatCustomCellValue,
  getCustomTabStore,
  matchesColumnFilter,
  normalizeColumnFormat,
  normalizeCustomSlug,
} from '../third_party/src/perfetto/ui/src/plugins/dev.agentprof.Agentprof/custom_tabs.ts';

const TOOLS_SQL = `INCLUDE PERFETTO MODULE dev.agentprof.tools;
SELECT name AS tool, COUNT(*) AS calls, SUM(dur) / 1e6 AS work_ms FROM dev_agentprof_tool_calls GROUP BY name`;

function makeEngine(columns: string[], rows: Record<string, unknown>[]) {
  return {
    query: async (_sql: string) => ({
      columns: () => [...columns],
      iter: () => {
        let idx = -1;
        return {
          valid: () => idx + 1 < rows.length,
          next: () => { idx++; },
          get: (col: string) => rows[idx]?.[col] ?? null,
        };
      },
    }),
  };
}

function makeTrace(engine: ReturnType<typeof makeEngine>) {
  const navigated: string[] = [];
  return {
    trace: {
      engine,
      raf: {scheduleFullRedraw: () => {}},
      settings: undefined,
      traceInfo: {cached: false, uuid: 'test-trace'},
      getCurrentRoute: () => ({page: '/agentprof', args: {}}),
      navigate: (uri: string) => { navigated.push(uri); },
    } as never,
    navigated,
  };
}

test('custom tab helpers normalize, format, filter, and compare', () => {
  expect(normalizeCustomSlug(' Session Comparison! ', 'fallback')).toBe('session-comparison');
  expect(normalizeCustomSlug('', 'fallback')).toBe('fallback');
  expect(normalizeColumnFormat('duration')).toBe('duration_ns');
  expect(normalizeColumnFormat('tok/s')).toBe('throughput_tok_s');
  expect(normalizeColumnFormat('percent')).toBe('percent');
  expect(normalizeColumnFormat('cost')).toBe('cost_usd');
  expect(normalizeColumnFormat('unknown-format')).toBe('auto');
  expect(formatCustomCellValue(1_500_000_000, 'duration_ns')).toBe('1.5s');
  expect(formatCustomCellValue(1500, 'bytes')).toBe('1.50 KB');
  expect(formatCustomCellValue(0.042, 'cost_usd')).toBe('$0.042');
  expect(formatCustomCellValue(0.5, 'percent')).toBe('0.5%');
  expect(formatCustomCellValue(null)).toBe('—');
  expect(matchesColumnFilter('read', 'read', 'rea')).toBe(true);
  expect(matchesColumnFilter(150, '150', '>100')).toBe(true);
  expect(matchesColumnFilter(50, '50', '>100')).toBe(false);
  expect(matchesColumnFilter(50, '50', '<=50')).toBe(true);
  expect(computeCustomDelta(90, 100, 'latency_ms', 'lower_is_better')).toMatchObject({tone: 'better'});
  expect(computeCustomDelta(110, 100, 'latency_ms', 'lower_is_better')).toMatchObject({tone: 'worse'});
  expect(computeCustomDelta(0.042, 0.068, 'cost_usd')).toMatchObject({tone: 'better'});
});

test('custom tab store upserts, updates, and removes tabs and cards', async () => {
  const engine = makeEngine(['tool', 'calls'], [{tool: 'read', calls: 3}]);
  const {trace} = makeTrace(engine);
  const store = getCustomTabStore(trace as never);
  const tab = await store.upsertTab(engine as never, {
    tabId: 'tool-comparison',
    title: 'Tool comparison',
    cards: [{title: 'Calls by tool', sql: TOOLS_SQL}],
  });
  expect(tab.key).toBe('custom:tool-comparison');
  expect(tab.cards[0]?.result?.totalRows).toBe(1);
  expect(tab.cards[0]?.result?.columns).toEqual(['tool', 'calls']);
  const updated = await store.upsertCard(engine as never, {
    tabId: 'tool-comparison',
    card: {cardId: 'calls-by-tool', title: 'Calls by tool', sql: TOOLS_SQL},
  });
  expect(updated.tab.cards).toHaveLength(1);
  expect(store.removeCard('tool-comparison', 'calls-by-tool')).toBe(true);
  expect(store.getTab('tool-comparison')).toBeUndefined();
  await store.upsertTab(engine as never, {tabId: 'x', title: 'X', cards: [{title: 'A', sql: TOOLS_SQL}]});
  expect(store.removeTab('x')).toBe(true);
});

test('custom card queries truncate at the row cap and surface errors', async () => {
  const many = Array.from({length: 5001}, (_, i) => ({n: i}));
  const result = await executeCustomCardQuery(makeEngine(['n'], many) as never, 'SELECT 1');
  expect(result.totalRows).toBe(5000);
  expect(result.truncated).toBe(true);
  const failing = {
    query: async () => { throw new Error('no such table'); },
  };
  const failed = await executeCustomCardQuery(failing as never, 'SELECT 1');
  expect(failed.error).toBe('no such table');
});

