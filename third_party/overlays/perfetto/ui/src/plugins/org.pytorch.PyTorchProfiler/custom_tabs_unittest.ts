// SPDX-License-Identifier: Apache-2.0
// Copyright (C) 2026 The Android Open Source Project
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//      http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import m from 'mithril';
import {Duration, Time} from '../../base/time';
import type {Trace} from '../../public/trace';
import type {Engine} from '../../trace_processor/engine';
import type {SqlValue} from '../../trace_processor/query_result';
import {
  ContextRegistry,
} from '../dev.perfetto.Intelletto/context';
import {ToolRegistry} from '../dev.perfetto.Intelletto/tools';
import type {IntellettoToolRegistrar} from '../dev.perfetto.Intelletto';
import {
  CustomSqlCard,
  formatCustomCellValue,
  getCustomTabStore,
  matchesColumnFilter,
  setOverviewActiveContext,
} from './custom_tabs';
import {registerPyTorchIntellettoTools} from './intelletto_tools';
import {PyTorchOverview} from './overview';

function makeQueryResult(
  columns: ReadonlyArray<string>,
  rows: ReadonlyArray<Record<string, SqlValue | bigint>>,
) {
  return {
    columns: () => [...columns],
    numRows: () => rows.length,
    iter: () => {
      let idx = 0;
      return {
        valid: () => idx < rows.length,
        next: () => {
          idx++;
        },
        get: (col: string) => rows[idx]?.[col] ?? null,
      };
    },
  };
}

function makeFakeRegistrar() {
  const tools = new ToolRegistry();
  const context = new ContextRegistry();
  const registrar: IntellettoToolRegistrar = {
    registerTool: (t) => tools.registerTool(t),
    registerContextProvider: (p) => context.registerContextProvider(p),
  };
  return {tools, context, registrar};
}

let root: HTMLDivElement;

beforeEach(() => {
  root = document.createElement('div');
  document.body.appendChild(root);
});

afterEach(() => {
  m.render(root, []);
  root.remove();
});

test('matchesColumnFilter supports substring and numeric comparison operators', () => {
  expect(matchesColumnFilter('ncclAllReduce', 'ncclAllReduce', 'allreduce')).toBe(
    true,
  );
  expect(matchesColumnFilter('ncclAllReduce', 'ncclAllReduce', 'allgather')).toBe(
    false,
  );
  expect(matchesColumnFilter(1500, '1.50us', '> 1000')).toBe(true);
  expect(matchesColumnFilter(1500, '1.50us', '> 2000')).toBe(false);
  expect(matchesColumnFilter(50, '50', '>= 50')).toBe(true);
  expect(matchesColumnFilter(50, '50', '<= 49')).toBe(false);
  expect(matchesColumnFilter(42, '42', '= 42')).toBe(true);
  expect(matchesColumnFilter(42, '42', '!= 42')).toBe(false);
  expect(matchesColumnFilter(1500000, '1.5ms', '1.5ms')).toBe(true);
});

test('formatCustomCellValue formats duration_ns, bytes, percent, and numbers', () => {
  expect(formatCustomCellValue(null)).toBe('—');
  expect(formatCustomCellValue(2_500_000, 'duration_ns')).toBe(
    Duration.humanise(2_500_000n),
  );
  expect(formatCustomCellValue(5_000_000, 'bytes')).toBe('5.00 MB');
  expect(formatCustomCellValue(87.654, 'percent')).toBe('87.7%');
  expect(formatCustomCellValue(12345, 'number')).toBe((12345).toLocaleString());
});

test('Intelletto tools create, update, report errors, and remove custom tabs', async () => {
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('BROKEN_TABLE')) {
      throw new Error('no such table: BROKEN_TABLE');
    }
    return makeQueryResult(
      ['kernel_name', 'calls', 'total_dur'],
      [
        {kernel_name: 'ncclDevKernel_AllReduce', calls: 12n, total_dur: 450000n},
        {kernel_name: 'aten::mm', calls: 48n, total_dur: 920000n},
      ],
    );
  });
  let currentSubpage = '';
  const navigate = vi.fn((href: string) => {
    const route = href.replace(/^#!/, '').split('?')[0] ?? '';
    currentSubpage = route.slice('/pytorch'.length);
  });
  const trace = {
    engine: {engineId: 'custom-tools-test', query} as unknown as Engine,
    navigate,
    traceInfo: {traceTitle: 'test.pftrace'},
    getCurrentRoute: () => ({
      page: '/pytorch',
      subpage: currentSubpage,
      args: {},
    }),
  } as unknown as Trace;

  setOverviewActiveContext(trace, {
    selectedSpan: {
      id: 0,
      name: 'Iteration 1',
      ts: Time.fromRaw(1000n),
      duration: Duration.fromRaw(5000n),
      upid: 1,
    },
    activeTabKey: 'summary',
  });

  const {tools, context, registrar} = makeFakeRegistrar();
  registerPyTorchIntellettoTools(registrar, trace);

  const upsertOut = await tools.call('upsert_pytorch_tab', {
    tabId: 'NCCL Collectives',
    title: 'NCCL Collectives',
    cards: [
      {
        cardId: 'top-kernels',
        title: 'Top Kernels',
        description: 'Ranked by total duration.',
        sql: 'SELECT kernel_name, calls, total_dur FROM kernels',
        columns: [
          {name: 'kernel_name', label: 'Kernel'},
          {name: 'calls', label: 'Calls', format: 'number'},
          {name: 'total_dur', label: 'Total Duration', format: 'duration_ns'},
        ],
      },
    ],
  });

  expect(upsertOut).toContain('OK: Tab "nccl-collectives"');
  expect(upsertOut).toContain('2 rows (columns: kernel_name, calls, total_dur)');
  expect(navigate).toHaveBeenCalledWith('#!/pytorch/custom:nccl-collectives');

  const store = getCustomTabStore(trace);
  expect(store.listTabs()).toHaveLength(1);
  expect(store.getTab('nccl-collectives')?.cards).toHaveLength(1);

  const ctxItems = context.buildContextItems();
  expect(ctxItems).toHaveLength(1);
  expect(ctxItems[0]?.label).toContain('PyTorch span #0');
  expect(ctxItems[0]?.label).toContain('1 custom tab');
  expect(ctxItems[0]?.payload).toContain('"tabId":"nccl-collectives"');

  const brokenOut = await tools.call('upsert_pytorch_card', {
    tabId: 'nccl-collectives',
    card: {
      cardId: 'broken-card',
      title: 'Broken Card',
      sql: 'SELECT * FROM BROKEN_TABLE',
    },
  });
  expect(brokenOut).toContain('ERROR: no such table: BROKEN_TABLE');
  expect(store.getTab('nccl-collectives')?.cards).toHaveLength(2);

  const removeCardOut = await tools.call('remove_pytorch_tab', {
    tabId: 'nccl-collectives',
    cardId: 'broken-card',
  });
  expect(removeCardOut).toContain('Removed card "broken-card"');
  expect(store.getTab('nccl-collectives')?.cards).toHaveLength(1);

  const removeTabOut = await tools.call('remove_pytorch_tab', {
    tabId: 'nccl-collectives',
  });
  expect(removeTabOut).toContain('Removed custom tab "nccl-collectives"');
  expect(store.listTabs()).toHaveLength(0);
});

test('CustomSqlCard supports 10-row limit expansion, per-column filtering, sorting, and slice selection', () => {
  const selectSqlEvent = vi.fn().mockResolvedValue(undefined);
  const rows = Array.from({length: 15}, (_, i) => ({
    slice_id: 100 + i,
    name: i % 2 === 0 ? `nccl_kernel_${i}` : `gemm_kernel_${i}`,
    calls: (i + 1) * 10,
    dur_ns: (15 - i) * 1000,
  }));
  const trace = {
    engine: {
      engineId: 'card-ui-test',
      query: vi.fn(),
    } as unknown as Engine,
    selection: {selectSqlEvent},
  } as unknown as Trace;

  const cardState = {
    id: 'kernels-card',
    kind: 'table' as const,
    title: 'Custom Kernels Table',
    description: 'Filterable custom SQL table.',
    sql: 'SELECT slice_id, name, calls, dur_ns FROM custom_kernels',
    columns: [
      {name: 'slice_id', label: 'Slice ID'},
      {name: 'name', label: 'Kernel Name'},
      {name: 'calls', label: 'Calls', format: 'number' as const},
      {name: 'dur_ns', label: 'Duration', format: 'duration_ns' as const},
    ],
    defaultLimit: 10,
    result: {
      columns: ['slice_id', 'name', 'calls', 'dur_ns'],
      rows,
      totalRows: 15,
      truncated: false,
    },
  };
  const tabState = {
    id: 'custom-analysis',
    key: 'custom:custom-analysis',
    title: 'Custom Analysis',
    icon: 'table_chart',
    cards: [cardState],
  };

  const rerender = () => {
    m.render(root, m(CustomSqlCard, {trace, tab: tabState, card: cardState}));
  };
  rerender();

  // Default 10-row limit
  expect(root.querySelectorAll('tbody tr.pf-pytorch-session-row')).toHaveLength(
    10,
  );
  expect(root.textContent).toContain('Showing 10 of 15 rows');
  const moreBtn = Array.from(root.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('Show all 15 rows'),
  );
  expect(moreBtn).toBeDefined();

  // Expand to all 15 rows
  moreBtn!.click();
  rerender();
  expect(root.querySelectorAll('tbody tr.pf-pytorch-session-row')).toHaveLength(
    15,
  );
  const lessBtn = Array.from(root.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('Show top 10 rows'),
  );
  expect(lessBtn).toBeDefined();
  lessBtn!.click();
  rerender();
  expect(root.querySelectorAll('tbody tr.pf-pytorch-session-row')).toHaveLength(
    10,
  );

  // Filter by Kernel Name substring ("nccl")
  const nameFilter = root.querySelector<HTMLInputElement>(
    'input[aria-label="Filter Kernel Name"]',
  );
  expect(nameFilter).not.toBeNull();
  nameFilter!.value = 'nccl';
  nameFilter!.dispatchEvent(new Event('input', {bubbles: true}));
  rerender();
  // Even indices 0,2,4,6,8,10,12,14 => 8 matching rows
  expect(root.querySelectorAll('tbody tr.pf-pytorch-session-row')).toHaveLength(
    8,
  );
  expect(root.textContent).toContain('Showing 8 of 8 matching rows (15 total)');

  // Additional numeric filter on Calls ("> 100")
  const callsFilter = root.querySelector<HTMLInputElement>(
    'input[aria-label="Filter Calls"]',
  );
  expect(callsFilter).not.toBeNull();
  callsFilter!.value = '> 100';
  callsFilter!.dispatchEvent(new Event('input', {bubbles: true}));
  rerender();
  // Indices 10 (calls=110), 12 (calls=130), 14 (calls=150) => 3 rows
  expect(root.querySelectorAll('tbody tr.pf-pytorch-session-row')).toHaveLength(
    3,
  );

  // Sort by Calls ascending/descending
  const callsHeader = root.querySelector<HTMLElement>(
    'th[data-label="Calls"]',
  );
  callsHeader?.click();
  rerender();
  const firstRowCells = root.querySelectorAll(
    'tbody tr.pf-pytorch-session-row:first-child td',
  );
  expect(firstRowCells[1]?.textContent).toBe('nccl_kernel_14');

  // Clicking a row with slice_id selects the slice in timeline
  root
    .querySelector<HTMLElement>('tbody tr.pf-pytorch-session-row:first-child')
    ?.click();
  expect(selectSqlEvent).toHaveBeenCalledWith('slice', 114, {
    scrollToSelection: true,
    switchToCurrentSelectionTab: true,
  });

  // Clear filters button restores rows
  const clearBtn = Array.from(root.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('Clear filters'),
  );
  expect(clearBtn).toBeDefined();
  clearBtn!.click();
  rerender();
  expect(root.querySelectorAll('tbody tr.pf-pytorch-session-row')).toHaveLength(
    10,
  );
});

test('PyTorchOverview renders custom tabs alongside built-in tabs', async () => {
  const query = vi.fn(async () =>
    makeQueryResult(['op', 'count'], [{op: 'aten::add', count: 5n}]),
  );
  const trace = {
    engine: {engineId: 'overview-custom-tab-test', query} as unknown as Engine,
    navigate: vi.fn(),
    traceInfo: {traceTitle: 'test.pftrace'},
    getCurrentRoute: () => ({
      page: '/pytorch',
      subpage: '/custom:agent-tab',
      args: {},
    }),
  } as unknown as Trace;

  const store = getCustomTabStore(trace);
  await store.upsertTab(trace.engine, {
    tabId: 'agent-tab',
    title: 'Agent Insights',
    cards: [
      {
        title: 'Custom Op Breakdown',
        sql: 'SELECT op, count FROM ops',
      },
    ],
  });

  m.render(
    root,
    m(PyTorchOverview, {
      trace,
      spans: [],
      subpage: '/custom:agent-tab',
    }),
  );

  expect(root.textContent).toContain('Agent Insights');
  expect(root.textContent).toContain('Custom Op Breakdown');
  expect(root.textContent).toContain('aten::add');
});

test('CustomSqlCard supports metrics scorecard, bars comparison, and table baseline row comparison for ranks/workloads', async () => {
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('workload_compare')) {
      return makeQueryResult(
        ['output_tps', 'ttft_ms', 'busy_pct'],
        [
          {output_tps: 1800, ttft_ms: 42.5, busy_pct: 91.2},
          {output_tps: 1200, ttft_ms: 68.0, busy_pct: 78.4},
        ],
      );
    }
    return makeQueryResult(
      ['rank_label', 'collective_ns', 'baseline_ns'],
      [
        {
          rank_label: 'Rank 0',
          collective_ns: 12_000_000n,
          baseline_ns: 10_000_000n,
        },
        {
          rank_label: 'Rank 1',
          collective_ns: 18_000_000n,
          baseline_ns: 10_000_000n,
        },
      ],
    );
  });

  const trace = {
    engine: {engineId: 'compare-cards-test', query} as unknown as Engine,
    navigate: vi.fn(),
    traceInfo: {traceTitle: 'compare.pftrace'},
    getCurrentRoute: () => ({
      page: '/pytorch',
      subpage: '/custom:workload-vs-rank',
      args: {},
    }),
  } as unknown as Trace;

  const store = getCustomTabStore(trace);
  await store.upsertTab(trace.engine, {
    tabId: 'workload-vs-rank',
    title: 'Rank & Workload Comparison',
    cards: [
      {
        cardId: 'kpi-scorecard',
        kind: 'metrics',
        title: 'Workload KPI Comparison (Span 1 vs Span 2)',
        sql: 'SELECT output_tps, ttft_ms, busy_pct FROM workload_compare',
        columns: [
          {
            name: 'output_tps',
            label: 'Output Throughput',
            format: 'throughput_tok_s',
            polarity: 'higher_is_better',
          },
          {
            name: 'ttft_ms',
            label: 'Mean TTFT',
            format: 'latency_ms',
            polarity: 'lower_is_better',
          },
          {
            name: 'busy_pct',
            label: 'Accelerator Busy',
            format: 'percent',
            polarity: 'higher_is_better',
          },
        ],
      },
      {
        cardId: 'rank-bars',
        kind: 'bars',
        title: 'Collective Time by Rank vs Baseline',
        sql: 'SELECT rank_label, collective_ns, baseline_ns FROM rank_collectives',
        columns: [
          {
            name: 'collective_ns',
            label: 'Collective Duration',
            format: 'duration_ns',
            polarity: 'lower_is_better',
            baselineColumn: 'baseline_ns',
          },
        ],
      },
      {
        cardId: 'rank-table',
        kind: 'table',
        title: 'Rank Table with Baseline Row 0',
        sql: 'SELECT rank_label, collective_ns FROM rank_collectives',
        baselineRowIndex: 0,
        columns: [
          {name: 'rank_label', label: 'Rank'},
          {
            name: 'collective_ns',
            label: 'Collective Share',
            format: 'share_bar',
            polarity: 'lower_is_better',
          },
        ],
      },
    ],
  });

  m.render(
    root,
    m(PyTorchOverview, {
      trace,
      spans: [],
      subpage: '/custom:workload-vs-rank',
    }),
  );

  // Metrics scorecard renders values and deltas between row 0 and row 1
  expect(root.textContent).toContain('Workload KPI Comparison');
  expect(root.textContent).toContain('1,800.0 tok/s');
  expect(root.textContent).toContain('(+600.0 tok/s) (+50.0%)');
  expect(root.textContent).toContain('42.50 ms');
  expect(root.textContent).toContain('(-25.50 ms) (-37.5%)');

  // Bars card renders rank bars with baseline comparison
  expect(root.textContent).toContain('Collective Time by Rank vs Baseline');
  expect(root.querySelectorAll('.pf-pytorch-custom-bar-row')).toHaveLength(2);
  expect(
    root.querySelectorAll('.pf-pytorch-workload__bar--baseline'),
  ).toHaveLength(2);

  // Table card with baselineRowIndex=0 highlights row 0 and shows share bar + delta on row 1
  expect(
    root.querySelectorAll('tr.pf-pytorch-session-row--baseline'),
  ).toHaveLength(1);
  expect(root.textContent).toContain('(+50.0%)');
});

test('upsert_pytorch_tab accepts tabTitle/tabIcon aliases and positional column specs for unaliased SQL columns', async () => {
  const query = vi.fn(async () =>
    makeQueryResult(
      ['rank', 'SUM(dur)'],
      [
        {rank: 0n, 'SUM(dur)': 10_000_000n},
        {rank: 1n, 'SUM(dur)': 15_000_000n},
      ],
    ),
  );
  const navigate = vi.fn();
  const trace = {
    engine: {engineId: 'alias-test', query} as unknown as Engine,
    navigate,
    traceInfo: {traceTitle: 'test.pftrace'},
    getCurrentRoute: () => ({
      page: '/pytorch',
      subpage: '/custom:rank-comparison',
      args: {},
    }),
  } as unknown as Trace;

  const {tools, registrar} = makeFakeRegistrar();
  registerPyTorchIntellettoTools(registrar, trace);

  const out = await tools.call('upsert_pytorch_tab', {
    tabId: 'rank-comparison',
    tabTitle: 'Rank Comparison',
    tabIcon: 'bar_chart',
    activate: true,
    cards: [
      {
        kind: 'table',
        title: 'Kernel Time by Rank',
        sql: 'SELECT rank, SUM(dur) FROM slice GROUP BY rank ORDER BY rank;',
        columns: [
          {name: 'rank', label: 'Rank', format: 'number', polarity: 'neutral'},
          {
            name: 'dur',
            label: 'Kernel Time (ns)',
            format: 'duration',
            polarity: 'lower',
          },
        ],
      },
    ],
  });

  expect(out).toContain('OK: Tab "rank-comparison" (Rank Comparison)');
  expect(navigate).toHaveBeenCalledWith('#!/pytorch/custom:rank-comparison');

  m.render(
    root,
    m(PyTorchOverview, {
      trace,
      spans: [],
      subpage: '/custom:rank-comparison',
    }),
  );

  expect(root.textContent).toContain('Rank Comparison');
  expect(root.textContent).toContain('Kernel Time (ns)');
  expect(root.textContent).toContain(Duration.humanise(10_000_000n));
  expect(root.textContent).toContain(Duration.humanise(15_000_000n));
});


