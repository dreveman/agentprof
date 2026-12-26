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
import {z} from 'zod';
import type {Trace} from '../../public/trace';
import type {IntellettoToolRegistrar} from '../dev.perfetto.Intelletto';
import {
  type CustomCardInput,
  type CustomCardKind,
  type CustomCardState,
  type CustomTabState,
  getCustomTabStore,
  getOverviewActiveContext,
  normalizeColumnFormat,
  normalizeCustomSlug,
  normalizePolarity,
} from './custom_tabs';
import {navigate} from './navigation';

export const PYTORCH_SQL_REFERENCE = `
PyTorch Profiler PerfettoSQL stdlib modules (start queries with the needed INCLUDE statements):
- \`INCLUDE PERFETTO MODULE org.pytorch.spans;\`
  - \`org_pytorch_spans(span_id, id, ts, dur, name, upid, machine_id, span_index, rank_count)\`
  - \`org_pytorch_span_processes(span_id, upid, pid, name, machine_id, process_label, processes)\` — \`process_label\` is e.g. \`'rank #0'\`, \`'rank #1'\`
  - \`org_pytorch_span_stats(span_id, operator_calls, thread_count, input_calls, python_calls, device_work, kernel_count, kernel_time, device_end)\`
- \`INCLUDE PERFETTO MODULE org.pytorch.accelerators;\`
  - \`org_pytorch_accelerator_devices(span_id, id, device_index, name, vendor, device_work, stream_count, kernel_count, kernel_time, busy_time, transfer_count, transfer_time, transfer_bytes)\` — \`id\` is \`ugpu\`, \`device_index\` is the rank/GPU index
  - \`org_pytorch_accelerator_utilization(span_id, ugpu, utilization_pct, memory_utilization_pct, hbm_bytes, llc_bytes, llc_read_hit_rate_pct, peak_memory_bytes)\`
- \`INCLUDE PERFETTO MODULE org.pytorch.kernels;\`
  - \`org_pytorch_kernels(span_id, ugpu, name, count, total, mean_duration, min_duration, p50_duration, p90_duration, p95_duration, p99_duration, max_duration, sample_id, sample_ts, sample_duration, is_collective)\` — \`ugpu\` matches \`org_pytorch_accelerator_devices.id\`; \`is_collective\` is 1 for kernels that move data between devices
  - \`org_pytorch_kernel_instances(span_id, ugpu, name, id, ts, dur)\`
- \`INCLUDE PERFETTO MODULE org.pytorch.ranks;\`
  - \`org_pytorch_rank_summary(span_id, rank, rank_recorded, upid, pid, operator_calls, step_count, step_time, active_start, active_end, ugpu, device_index, kernel_count, kernel_time, compute_kernel_time, collective_kernel_time, busy_time)\` — one row per rank with its device
  - \`org_pytorch_rank_cpu_stats(span_id, upid, operator_calls, step_count, step_time, cpu_start, cpu_end)\`
  - \`org_pytorch_rank_step_spans(span_id, id, upid, name, ts, dur)\`
- \`INCLUDE PERFETTO MODULE org.pytorch.operators;\`
  - \`org_pytorch_operators(span_id, name, count, inclusive, self, min_duration, p50_duration, p90_duration, p95_duration, p99_duration, max_duration, sample_id, sample_ts, sample_duration)\`
  - \`org_pytorch_functions(span_id, name, count, total, min_duration, p50_duration, p90_duration, p95_duration, p99_duration, max_duration, sample_id, sample_ts, sample_duration)\`
- \`INCLUDE PERFETTO MODULE org.pytorch.workload;\`
  - \`org_pytorch_workload_metrics(span_id, id, ts, dur, name, engine, label, tp_size, batch_size, max_concurrency, output_token_throughput, input_token_throughput, total_token_throughput, request_throughput, samples_per_second, duration_s, successful_requests, input_tokens, output_tokens, mean_ttft_ms, median_ttft_ms, p99_ttft_ms, mean_ttit_ms, median_ttit_ms, p99_ttit_ms)\`
- \`INCLUDE PERFETTO MODULE org.pytorch.memory;\`
  - \`org_pytorch_memory_summary(span_id, device_type, device_id, events, peak_allocated, peak_reserved)\`
`.trim();

const columnSpecSchema = z.object({
  name: z
    .string()
    .describe(
      'SQL column name returned by the card query (use `AS <name>` in SELECT so it matches).',
    ),
  label: z
    .string()
    .optional()
    .describe('Optional human-readable column header label.'),
  format: z
    .string()
    .optional()
    .describe(
      'Optional value formatter: "auto", "duration_ns" (nanoseconds), ' +
        '"latency_ms" (ms), "bytes" (KB/MB/GB), "percent" (%), ' +
        '"throughput_tok_s" (tok/s), "throughput_req_s" (req/s), "number", ' +
        '"string", "share_bar" (% of column sum with inline bar), or "bar" ' +
        '(value with inline bar scaled to column max).',
    ),
  polarity: z
    .string()
    .optional()
    .describe(
      'Direction for coloring baseline deltas: "lower_is_better", ' +
        '"higher_is_better", or "neutral".',
    ),
  baselineColumn: z
    .string()
    .optional()
    .describe(
      'Optional name of another SQL column in the same row to compare ' +
        'against (renders a colored delta badge and dual baseline bar).',
    ),
});

const metricItemSchema = z.object({
  label: z.string().describe('Metric box label.'),
  value: z
    .union([z.number(), z.string()])
    .describe('Primary metric value (number or pre-formatted string).'),
  baselineValue: z
    .number()
    .nullable()
    .optional()
    .describe(
      'Optional baseline numeric value to compute a (+diff) (+pct%) delta badge.',
    ),
  format: z
    .string()
    .optional()
    .describe('Optional formatter when `value` is a number.'),
  subtitle: z
    .string()
    .optional()
    .describe('Optional secondary caption below the headline value.'),
  pct: z
    .number()
    .optional()
    .describe('Optional 0-100 progress bar percentage.'),
  baselinePct: z
    .number()
    .optional()
    .describe('Optional 0-100 baseline progress bar percentage.'),
  polarity: z
    .string()
    .optional()
    .describe('Polarity for coloring the delta against `baselineValue`.'),
});

const cardInputSchema = z.object({
  cardId: z
    .string()
    .optional()
    .describe(
      'Stable identifier for the card within the tab (e.g. "rank-comparison"). ' +
        'Derived from title if omitted.',
    ),
  id: z.string().optional().describe('Alias for `cardId`.'),
  kind: z
    .string()
    .optional()
    .describe(
      'Card visual type (defaults to "table"): ' +
        '"table" renders a sortable, per-column filterable table with row ' +
        'baseline comparison; ' +
        '"metrics" renders a 4-column KPI scorecard grid (either from `metrics` ' +
        'items, a SQL query returning (label, value, baseline_value?, subtitle?, pct?), ' +
        'or a 1-to-2-row SQL query where row 0 is current and row 1 is baseline); ' +
        '"bars" renders proportional horizontal comparison bars per rank/step/workload.',
    ),
  title: z
    .string()
    .optional()
    .describe('Card heading shown at the top of the card.'),
  description: z
    .string()
    .optional()
    .describe('Optional short explanation shown below the card heading.'),
  sql: z
    .string()
    .optional()
    .describe(
      'PerfettoSQL query populating the card. Start with ' +
        '`INCLUDE PERFETTO MODULE org.pytorch.<module>;` when querying ' +
        '`org_pytorch_*` tables, and always alias expressions with `AS <col>`. ' +
        'Include `slice_id` (or `id` + `ts`/`dur`) if rows/bars should link ' +
        'to timeline slices on click.',
    ),
  query: z.string().optional().describe('Alias for `sql`.'),
  columns: z
    .array(columnSpecSchema)
    .optional()
    .describe(
      'Optional display labels, value formats, polarity, and baselineColumn ' +
        'for SQL columns.',
    ),
  metrics: z
    .array(metricItemSchema)
    .optional()
    .describe(
      'Explicit KPI metric boxes when kind="metrics" (optional alternative to `sql`).',
    ),
  defaultLimit: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'Number of rows/bars shown initially before clicking "Show all" ' +
        '(defaults to 10).',
    ),
  baselineRowIndex: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      'Optional 0-based row index to use as the initial baseline row in a ' +
        '"table" or "bars" card (e.g. 0 to compare all ranks or workloads against row 0).',
    ),
});

function normalizeCardKind(raw?: string): CustomCardKind {
  if (!raw) return 'table';
  const lower = raw.trim().toLowerCase();
  if (
    lower === 'metrics' ||
    lower === 'metric' ||
    lower === 'kpi' ||
    lower === 'scorecard'
  ) {
    return 'metrics';
  }
  if (
    lower === 'bars' ||
    lower === 'bar' ||
    lower === 'bar_chart' ||
    lower === 'barchart'
  ) {
    return 'bars';
  }
  return 'table';
}

function normalizeCardInput(
  raw: z.infer<typeof cardInputSchema>,
  index: number,
): CustomCardInput {
  const cardId = raw.cardId ?? raw.id;
  const title = raw.title?.trim() || cardId || `Card ${index + 1}`;
  return {
    cardId,
    kind: normalizeCardKind(raw.kind),
    title,
    description: raw.description,
    sql: raw.sql ?? raw.query,
    columns: raw.columns?.map((c) => ({
      name: c.name,
      label: c.label,
      format:
        c.format !== undefined ? normalizeColumnFormat(c.format) : undefined,
      polarity:
        c.polarity !== undefined ? normalizePolarity(c.polarity) : undefined,
      baselineColumn: c.baselineColumn,
    })),
    metrics: raw.metrics?.map((mItem) => ({
      label: mItem.label,
      value: mItem.value,
      baselineValue: mItem.baselineValue,
      format:
        mItem.format !== undefined
          ? normalizeColumnFormat(mItem.format)
          : undefined,
      subtitle: mItem.subtitle,
      pct: mItem.pct,
      baselinePct: mItem.baselinePct,
      polarity:
        mItem.polarity !== undefined
          ? normalizePolarity(mItem.polarity)
          : undefined,
    })),
    defaultLimit: raw.defaultLimit,
    baselineRowIndex: raw.baselineRowIndex,
  };
}

function humanizeSlug(slug: string): string {
  return slug
    .replace(/^custom:/i, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
    .trim();
}

function formatCardStatus(card: CustomCardState): string {
  if (
    card.kind === 'metrics' &&
    card.metrics &&
    card.metrics.length > 0 &&
    !card.sql
  ) {
    return `- Card "${card.id}" (${card.title}, kind=metrics): OK, ${card.metrics.length} metric items`;
  }
  const res = card.result;
  if (!res) {
    return `- Card "${card.id}" (${card.title}, kind=${card.kind}): pending`;
  }
  if (res.error) {
    return `- Card "${card.id}" (${card.title}, kind=${card.kind}): ERROR: ${res.error}`;
  }
  return (
    `- Card "${card.id}" (${card.title}, kind=${card.kind}): OK, ${res.totalRows}${res.truncated ? '+' : ''} rows ` +
    `(columns: ${res.columns.join(', ')})`
  );
}

function formatTabResponse(tab: CustomTabState): string {
  const hasErrors = tab.cards.some((c) => Boolean(c.result?.error));
  const lines = [
    hasErrors
      ? `Tab "${tab.id}" (${tab.title}) updated at /pytorch/${tab.key}, but some card queries failed. Fix the SQL and call upsert_pytorch_tab or upsert_pytorch_card again:`
      : `OK: Tab "${tab.id}" (${tab.title}) is open at /pytorch/${tab.key} with ${tab.cards.length} ${tab.cards.length === 1 ? 'card' : 'cards'}:`,
    ...tab.cards.map(formatCardStatus),
  ];
  return lines.join('\n');
}

export function registerPyTorchIntellettoTools(
  registrar: IntellettoToolRegistrar,
  trace: Trace,
): void {
  const store = getCustomTabStore(trace);

  registrar.registerTool({
    name: 'upsert_pytorch_tab',
    description:
      'Create or replace a custom tab on the PyTorch Profiler Overview page ' +
      'containing one or more custom cards ("table", "metrics" scorecard, or ' +
      '"bars" comparison). Use this when the user asks to add a custom tab, ' +
      'compare ranks or workloads/spans, or build a custom dashboard on the ' +
      'PyTorch Profiler page. All card SQL queries are validated immediately; ' +
      'if any query fails, the error is returned so you can fix the SQL and ' +
      'call the tool again.\n\n' +
      PYTORCH_SQL_REFERENCE,
    mutating: true,
    shape: {
      tabId: z
        .string()
        .optional()
        .describe(
          'Stable slug for the custom tab (e.g. "rank-comparison"). Reusing ' +
            'the same tabId updates the existing tab in place.',
        ),
      title: z
        .string()
        .optional()
        .describe('Tab title shown in the PyTorch Profiler tab bar.'),
      tabTitle: z.string().optional().describe('Alias for `title`.'),
      icon: z
        .string()
        .optional()
        .describe(
          'Optional Material icon name for the tab (defaults to "table_chart").',
        ),
      tabIcon: z.string().optional().describe('Alias for `icon`.'),
      activate: z
        .boolean()
        .optional()
        .describe(
          'Whether to switch the PyTorch Profiler view to this tab ' +
            'immediately (defaults to true).',
        ),
      cards: z
        .array(cardInputSchema)
        .optional()
        .describe(
          'Cards ("table", "metrics", or "bars") to render in the tab.',
        ),
      card: cardInputSchema
        .optional()
        .describe('Optional single card (convenience alternative to `cards`).'),
    },
    callback: async ({
      tabId,
      title,
      tabTitle,
      icon,
      tabIcon,
      activate,
      cards,
      card,
    }) => {
      const rawCards = cards ?? (card ? [card] : []);
      if (rawCards.length === 0) {
        throw new Error(
          'Pass at least one card in `cards` (or `card`) to upsert_pytorch_tab.',
        );
      }
      const normalizedCards = rawCards.map((c, i) => normalizeCardInput(c, i));
      const resolvedTitle =
        title?.trim() ||
        tabTitle?.trim() ||
        (tabId ? humanizeSlug(tabId) : undefined) ||
        normalizedCards[0]?.title ||
        'Custom';
      const resolvedTabId = tabId?.trim() || resolvedTitle;
      const resolvedIcon = icon?.trim() || tabIcon?.trim();

      const tab = await store.upsertTab(trace.engine, {
        tabId: resolvedTabId,
        title: resolvedTitle,
        icon: resolvedIcon,
        cards: normalizedCards,
      });
      if (activate !== false) {
        navigate(trace, `/pytorch/${tab.key}`);
      }
      trace.raf?.scheduleFullRedraw?.();
      m.redraw();
      return formatTabResponse(tab);
    },
  });

  registrar.registerTool({
    name: 'upsert_pytorch_card',
    description:
      'Add or update a single card ("table", "metrics", or "bars") inside a ' +
      'custom tab on the PyTorch Profiler page (creating the tab if it does ' +
      'not exist yet). Use this to append a new card to an existing custom ' +
      'tab or to fix/edit one card without resending the other cards.',
    mutating: true,
    shape: {
      tabId: z
        .string()
        .describe('Target custom tab slug (e.g. "rank-comparison").'),
      title: z
        .string()
        .optional()
        .describe('Tab title if creating a new tab or renaming it.'),
      tabTitle: z.string().optional().describe('Alias for `title`.'),
      icon: z
        .string()
        .optional()
        .describe('Optional Material icon name for the tab.'),
      tabIcon: z.string().optional().describe('Alias for `icon`.'),
      activate: z
        .boolean()
        .optional()
        .describe(
          'Whether to switch the PyTorch Profiler view to this tab ' +
            '(defaults to true).',
        ),
      card: cardInputSchema.describe('The card to add or update in the tab.'),
    },
    callback: async ({
      tabId,
      title,
      tabTitle,
      icon,
      tabIcon,
      activate,
      card,
    }) => {
      const normalizedCard = normalizeCardInput(card, 0);
      const {tab, card: updatedCard} = await store.upsertCard(trace.engine, {
        tabId,
        tabTitle: title ?? tabTitle,
        tabIcon: icon ?? tabIcon,
        card: normalizedCard,
      });
      if (activate !== false) {
        navigate(trace, `/pytorch/${tab.key}`);
      }
      trace.raf?.scheduleFullRedraw?.();
      m.redraw();
      if (updatedCard.result?.error) {
        return (
          `Card "${updatedCard.id}" updated on tab "${tab.id}", but its SQL query failed. ` +
          `Fix the SQL and call upsert_pytorch_card again:\n` +
          formatCardStatus(updatedCard)
        );
      }
      return (
        `OK: Card "${updatedCard.id}" on tab "${tab.id}" (/pytorch/${tab.key}) is ready.\n` +
        formatCardStatus(updatedCard)
      );
    },
  });

  registrar.registerTool({
    name: 'remove_pytorch_tab',
    description:
      'Remove a custom tab (or a single card within a custom tab when ' +
      '`cardId` is specified) from the PyTorch Profiler Overview page.',
    mutating: true,
    shape: {
      tabId: z.string().describe('Slug of the custom tab to remove.'),
      cardId: z
        .string()
        .optional()
        .describe(
          'If set, remove only this card from the tab instead of the whole tab.',
        ),
    },
    callback: async ({tabId, cardId}) => {
      const normTabId = normalizeCustomSlug(tabId, '');
      const existingTab = store.getTab(normTabId);
      if (!existingTab) {
        return `No custom tab "${tabId}" found.`;
      }
      const activeCtx = getOverviewActiveContext(trace);
      if (cardId !== undefined && cardId.trim() !== '') {
        const removed = store.removeCard(normTabId, cardId);
        if (!removed) {
          return `No card "${cardId}" found on custom tab "${existingTab.id}".`;
        }
        if (
          !store.getTab(normTabId) &&
          activeCtx.activeTabKey === existingTab.key
        ) {
          navigate(trace, '/pytorch/summary');
        }
        trace.raf?.scheduleFullRedraw?.();
        m.redraw();
        return `OK: Removed card "${cardId}" from tab "${existingTab.id}".`;
      }
      store.removeTab(normTabId);
      if (activeCtx.activeTabKey === existingTab.key) {
        navigate(trace, '/pytorch/summary');
      }
      trace.raf?.scheduleFullRedraw?.();
      m.redraw();
      return `OK: Removed custom tab "${existingTab.id}".`;
    },
  });

  registrar.registerContextProvider({
    id: 'org.pytorch.PyTorchProfiler#overview',
    description: `PyTorch Profiler overview context (kind "pytorch_overview"):
- "selectedSpan" gives the active PyTorch Profiler or Workload span ("spanId",
  "name", "ts", "dur" in trace-processor nanoseconds, and "rankCount").
- "baselineSpan" gives the span marked as baseline for comparison, if any.
- "spans" lists all captured profiler/workload spans in the trace.
- "activeTab" is the tab key currently shown on the PyTorch Profiler page.
- "customTabs" lists any custom tabs and cards created via upsert_pytorch_tab
  or upsert_pytorch_card so they can be updated or removed by id.

${PYTORCH_SQL_REFERENCE}`,
    getContext() {
      const ctx = getOverviewActiveContext(trace);
      const customTabs = store.listTabs();
      if (
        ctx.selectedSpan === undefined &&
        (ctx.spans === undefined || ctx.spans.length === 0) &&
        customTabs.length === 0
      ) {
        return undefined;
      }
      const span = ctx.selectedSpan;
      const summaryParts: string[] = [];
      if (span) {
        summaryParts.push(`PyTorch span #${span.id} (${span.name})`);
      }
      if (ctx.baselineSpan && ctx.baselineSpan.id !== span?.id) {
        summaryParts.push(`vs baseline #${ctx.baselineSpan.id}`);
      }
      if (customTabs.length > 0) {
        summaryParts.push(
          `${customTabs.length} custom ${customTabs.length === 1 ? 'tab' : 'tabs'}`,
        );
      }
      return {
        summary: summaryParts.join(' · ') || 'PyTorch Profiler',
        data: {
          kind: 'pytorch_overview',
          activeTab: ctx.activeTabKey ?? 'summary',
          selectedSpan: span
            ? {
                spanId: span.id,
                name: span.name,
                ts: Number(span.ts),
                dur: Number(span.duration),
                rankCount: span.members?.length ?? 1,
              }
            : undefined,
          baselineSpan: ctx.baselineSpan
            ? {
                spanId: ctx.baselineSpan.id,
                name: ctx.baselineSpan.name,
                ts: Number(ctx.baselineSpan.ts),
                dur: Number(ctx.baselineSpan.duration),
                rankCount: ctx.baselineSpan.members?.length ?? 1,
              }
            : undefined,
          spans: ctx.spans?.map((s) => ({
            spanId: s.id,
            name: s.name,
            ts: Number(s.ts),
            dur: Number(s.duration),
            rankCount: s.members?.length ?? 1,
          })),
          customTabs: customTabs.map((t) => ({
            tabId: t.id,
            title: t.title,
            route: `/pytorch/${t.key}`,
            cards: t.cards.map((c) => ({
              cardId: c.id,
              kind: c.kind,
              title: c.title,
              defaultLimit: c.defaultLimit,
              rowCount: c.result?.totalRows ?? c.metrics?.length ?? 0,
              error: c.result?.error,
            })),
          })),
        },
      };
    },
  });
}
