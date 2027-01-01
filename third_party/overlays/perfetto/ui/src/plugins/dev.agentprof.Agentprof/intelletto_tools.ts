// SPDX-License-Identifier: Apache-2.0

// Intelletto assistant tools for Agent Profiler: create, update, and remove
// custom Overview tabs whose cards are populated by PerfettoSQL queries, and
// a context provider describing the active tab, selected/baseline profiles,
// and any custom tabs.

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

export const AGENTPROF_SQL_REFERENCE = `
Agent Profiler PerfettoSQL stdlib modules (start queries with the needed INCLUDE statements; all tables are in the bundled dev.agentprof.* SQL package, and durations in slice tables are nanoseconds unless a column name ends in _ms):
- \`INCLUDE PERFETTO MODULE dev.agentprof.sessions;\`
  - \`dev_agentprof_root_sessions(capture_id, session, harness, provider, model, model_identities, effort, duration_ms, turns, responses, tools, incomplete, input_tokens, prompt_tokens, prompt_samples, cache_read_tokens, cost_usd, cost_input_usd, cost_output_usd, cost_cache_read_usd, cost_cache_write_usd, auxiliary_cost_usd, cost_samples, cost_event_count, output_tokens, peak_context, context_window_tokens, context_share, subagents, prompt_text)\` — one row per root session (subagents and auxiliary compaction/model-call spend rolled up)
  - \`dev_agentprof_session_details(capture_id, root_capture_id, session, capture, harness, provider, model, model_identities, role, child_role, subagent_type, duration_ms, turns, responses, tools, incomplete, input_tokens, prompt_tokens, prompt_samples, cache_read_tokens, cost_usd, cost_input_usd, cost_output_usd, cost_cache_read_usd, cost_cache_write_usd, auxiliary_cost_usd, cost_samples, cost_event_count, output_tokens, tokens_per_s, peak_context, context_window_tokens, context_share, model_busy_ms, peak_model_responses)\` — one row per capture, including subagents
  - \`dev_agentprof_inventory(capture_id, session, capture, harness, provider, model, effort, context_window_tokens, retained_extent_ms, prompts, responses, tools, incomplete, measured_responses, ...)\`
  - \`dev_agentprof_delegation\` (with \`return_delivery_ts\`, \`return_lag_ms\`, \`round_trip_ms\`), \`dev_agentprof_delegation_flows\` (\`spawn\`, \`return\`, \`message\` flow edges), and \`dev_agentprof_child_launches\` — subagent launches, return/message flows, and child session correlation
- \`INCLUDE PERFETTO MODULE dev.agentprof.models;\`
  - \`dev_agentprof_messages(id, capture_id, ts, dur, provider, model, stop_reason, query_source, first_ns, message_ns, input_tokens, prompt_tokens, prompt_tokens_basis, output_tokens, cache_read_tokens, cache_write_tokens, cache_write_1h_tokens, reasoning_tokens, cost_usd, cost_input_usd, cost_output_usd, cost_cache_read_usd, cost_cache_write_usd, incomplete)\` — one row per assistant message; first_ns/message_ns are nanoseconds, first content is measured from message start, prompt_tokens is total prompt input including cached tokens when known, and cost_*_usd is NULL when not reported
  - \`dev_agentprof_cost_events(id, capture_id, ts, kind, provider, model, cost_usd, cost_input_usd, cost_output_usd, cost_cache_read_usd, cost_cache_write_usd)\` — unified per-event LLM spend across assistant-message, model-call, and compaction slices that recorded cost_usd
  - \`dev_agentprof_models(provider, model, responses, first_content_ms, duration_ms, input_tokens, prompt_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, cost_input_usd, cost_output_usd, cost_cache_read_usd, cost_cache_write_usd, latency_samples, input_samples, prompt_samples, output_samples, cost_samples)\`
  - \`dev_agentprof_model_cohorts\` — per-capture/provider/model scorecard with mean/median/p95 duration, first-content latency, reported_prompt_tokens / prompt_samples, and reported_cost_usd / cost_samples
  - \`dev_agentprof_provider_requests\` — provider request spans through response headers (not full stream latency)
  - \`dev_agentprof_responses(id, capture_id, ts, session, provider, model, first_content_ms, duration_ms, input_tokens, prompt_tokens, prompt_tokens_basis, output_tokens, cache_read_tokens, cache_write_tokens, cache_write_1h_tokens, reasoning_tokens, cost_usd, cost_input_usd, cost_output_usd, cost_cache_read_usd, cost_cache_write_usd, stop_reason, query_source, start_ts, timing, incomplete)\` — messages with latency already in milliseconds
- \`INCLUDE PERFETTO MODULE dev.agentprof.tools;\`
  - \`dev_agentprof_tool_calls(id, capture_id, ts, dur, name, kind, call_id, parent_call_id, is_error, timing, provider, model, model_kind, question_count, image_count, stop_reason, input_tokens, output_tokens, total_tokens, cost_usd, incomplete, start_not_recorded)\` — kind is 'tool-execution', 'script' (codemode), or 'model-call' (models.classify / models.generateImages from codemode). Tool durations are nanoseconds here; use dur/1e6 for ms. Model-call durations may be NULL when the start was never observed (start_not_recorded=1).
  - \`dev_agentprof_tool_call_details\` — tool_calls plus intent, JSON-grouped arguments, and output/output_truncated (the start of each tool result when the recording kept tool output)
  - \`dev_agentprof_tools_overview(tool, calls, work_ms, longest_ms, errors, outcomes, incomplete)\` — completed tool-execution work only; script and model-call time is excluded
  - \`dev_agentprof_tool_executions(id, capture_id, session, ts, dur, tool, duration_ms, incomplete, is_error, intent, arguments, args_truncated, output, output_truncated, call_id, ...)\` — tool executions with payloads; duration_ms is NULL for unfinished calls
  - \`dev_agentprof_tool_summary(capture_id, kind, operation, timing, calls, incomplete, duration_samples, summed_work_ms, longest_ms, errors)\`
  - \`dev_agentprof_scripts\` and \`dev_agentprof_script_calls\` — codemode scripts and their nested calls
  - \`dev_agentprof_model_calls\` — classifier/image-model calls with question_count, classifier_questions, classifier_answers, usage, and cost
- \`INCLUDE PERFETTO MODULE dev.agentprof.turns;\`
  - \`dev_agentprof_turns_with_prompts(prompt_id, capture_id, root_capture_id, is_subagent, start_ts, display_end_ts, duration_ms, turn_number, cost_usd, cost_samples, models_only_ns, tools_only_ns, overlap_ns, unattributed_ns, prompt_text, ...)\` — one row per user prompt (turn); *_ns durations are nanoseconds and unattributed_ns must not be called waiting
  - \`dev_agentprof_profile_turn_summary(root_capture_id, turns, root_turns, completed_turns, total_turn_ms, avg_turn_ms, longest_turn_ms, models_only_ms, tools_only_ms, overlap_ms, unattributed_ms, model_calls, tools, output_tokens, cost_usd, cost_samples, avg_responses_per_turn, avg_tools_per_turn)\` — per-profile turn rollup for cross-profile comparison
  - \`dev_agentprof_turn_events\` — per-turn waterfall events; \`dev_agentprof_turn_waterfall(prompt_id, max_rows)\` adds tool arguments, per-event \`cost_usd\` / component split, and for model responses \`response_text\`/\`response_truncated\` (the start of each reply when the recording kept reply text, else NULL); \`dev_agentprof_turn_unassigned\` — operations with no prompt attribution
- \`INCLUDE PERFETTO MODULE dev.agentprof.activity;\`
  - \`dev_agentprof_recording_summary(sessions, subagents, ...)\`, \`dev_agentprof_recording_headline\`, \`dev_agentprof_activity_summary\` — trace-wide totals, activity split, and model-busy time
  - \`dev_agentprof_capture_occupancy\` and \`dev_agentprof_session_activity_bins\` — per-capture activity over time
  - Per-profile versions, filtered by \`root_capture_id\`: \`dev_agentprof_profile_summary\`, \`dev_agentprof_profile_activity_summary\`, and \`dev_agentprof_profile_tool_concurrency_bins\` here, \`dev_agentprof_profile_models\` in dev.agentprof.sessions, \`dev_agentprof_profile_tools\` in dev.agentprof.tools
- \`INCLUDE PERFETTO MODULE dev.agentprof.context;\`
  - \`dev_agentprof_context_latest\`, \`dev_agentprof_context_observations\`, \`dev_agentprof_context_history\`, \`dev_agentprof_context_summary\` (with \`baseline_tokens\` / \`baseline_categories\` for Turn-1 overhead), \`dev_agentprof_skills\` (per-skill token attribution) — estimated context composition (character-based estimates, not provider-measured prompt tokens)
  - \`dev_agentprof_context_cache\` — per-response prompt cache reuse (\`prompt_tokens\`, \`cache_read_tokens\`, \`reusable_tokens\`, \`lost_tokens\`, \`new_tokens\`, \`cost_usd\`, \`cost_input_usd\`, \`cost_output_usd\`, \`cost_cache_read_usd\`, \`cost_cache_write_usd\`, \`idle_gap_ms\`, \`cache_loss_cause\`)
  - \`dev_agentprof_compactions\` — compaction events with \`name\`, \`trigger\`, \`skipped\`, \`success\`, before/after context estimates, \`reclaimed_tokens\`, and \`cost_usd\`
- \`INCLUDE PERFETTO MODULE dev.agentprof.captures;\`
  - \`dev_agentprof_captures\`, \`dev_agentprof_capture_runs\`, \`dev_agentprof_capture_health\` — capture identity, labels, configuration, and health counters (dropped events, lane overflows)
- \`INCLUDE PERFETTO MODULE dev.agentprof.runtime;\`
  - \`dev_agentprof_runtime_summary\` and \`dev_agentprof_runtime_samples\` — process RSS/heap/CPU samples
- \`INCLUDE PERFETTO MODULE dev.agentprof.system;\`
  - \`dev_agentprof_system_coverage\`, \`dev_agentprof_system_profile_summary\` (includes \`total_cpu_ms\` and \`wait_ms\`), \`dev_agentprof_system_host_summary\` — companion Linux system-trace coverage, host CPU/iowait/memory/page faults, and per-profile CPU/runnable/D-state rollups
  - \`dev_agentprof_system_process_groups(root_capture_id, process_group_key, process_name, relation, instances, thread_count, running_ms, runnable_ms, uninterruptible_ms, io_wait_ms, peak_rss_bytes, perf_samples)\` — per-profile process breakdown grouped by program and tree relation for cross-profile comparison
  - \`dev_agentprof_capture_process_tree\`, \`dev_agentprof_system_process_summary\`, \`dev_agentprof_system_thread_summary\`, \`dev_agentprof_tool_system_activity\`, \`dev_agentprof_tool_system_summary\`, \`dev_agentprof_session_system_summary\` — harness + descendant tool process tree, thread scheduling states, peak RSS, and tool/session system activity (always check \`dev_agentprof_system_coverage\` first)
- \`INCLUDE PERFETTO MODULE dev.agentprof.turn_system;\`
  - \`dev_agentprof_turn_system_activity(root_capture_id, max_turns)\` — CPU, scheduling, memory, and spawned processes per turn; pass NULL for every profile
- \`INCLUDE PERFETTO MODULE dev.agentprof.inference_profile;\` (recordings with a linked SGLang/PyTorch trace)
  - \`dev_agentprof_linked_spans\`, \`dev_agentprof_message_inference\` (includes \`exported_cached_tokens\`, \`kv_cached_tokens\`, \`kv_cache_source\`), and \`dev_agentprof_message_steps\` — profiler spans of each profile, and the recorded steps of each response
  - \`dev_agentprof_profile_steps(root_capture_id, span_id, step_id, forward_id, stage, batch_size, ts, message_ids, linked_requests, query_tokens, kv_tokens, prior_kv_tokens, batch_reqs, batch_query_tokens, batch_kv_tokens, component, first_ts, summed_gpu_ns)\` — one row per step and component stage; \`dev_agentprof_step_evidence\` — annotated CPU time and individual kernels of a step
  - \`dev_agentprof_profile_step_totals(root_capture_id, span_id, step_id, forward_id, stage, batch_size, linked_requests, query_tokens, kv_tokens, prior_kv_tokens, batch_reqs, batch_query_tokens, batch_kv_tokens, message_ids, ts, step_ns, summed_gpu_ns)\` — one row per step with whole-batch token totals and GPU work
Guidance: alias every selected expression with \`AS <col>\`, never invent columns, and prefer the *_ms / summary views above over raw \`slice\` rows. Durations from \`slice.dur\` are nanoseconds. Token counts are reported usage only; missing usage stays NULL. Do not present unattributed time, script/model-call intervals, or response-header time as waiting or as full request latency. Include \`slice_id\` (or \`id\` + \`ts\`/\`dur\`) if card rows or bars should link to timeline slices on click.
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
      'Stable identifier for the card within the tab (e.g. "tool-comparison"). ' +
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
        '"metrics" renders a KPI scorecard grid (either from `metrics` ' +
        'items, a SQL query returning (label, value, baseline_value?, subtitle?, pct?), ' +
        'or a 1-to-2-row SQL query where row 0 is current and row 1 is baseline); ' +
        '"bars" renders proportional horizontal comparison bars per session/tool/turn.',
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
        '`INCLUDE PERFETTO MODULE dev.agentprof.<module>;` when querying ' +
        '`dev_agentprof_*` tables, and always alias expressions with `AS <col>`. ' +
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
        '"table" or "bars" card (e.g. 0 to compare all sessions against row 0).',
    ),
});

function normalizeCardKind(raw?: string): CustomCardKind {
  if (!raw) return 'table';
  const lower = raw.trim().toLowerCase();
  if (lower === 'metrics' || lower === 'metric' || lower === 'kpi' || lower === 'scorecard') return 'metrics';
  if (lower === 'bars' || lower === 'bar' || lower === 'bar_chart' || lower === 'barchart') return 'bars';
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
      format: c.format !== undefined ? normalizeColumnFormat(c.format) : undefined,
      polarity: c.polarity !== undefined ? normalizePolarity(c.polarity) : undefined,
      baselineColumn: c.baselineColumn,
    })),
    metrics: raw.metrics?.map((mItem) => ({
      label: mItem.label,
      value: mItem.value,
      baselineValue: mItem.baselineValue,
      format: mItem.format !== undefined ? normalizeColumnFormat(mItem.format) : undefined,
      subtitle: mItem.subtitle,
      pct: mItem.pct,
      baselinePct: mItem.baselinePct,
      polarity: mItem.polarity !== undefined ? normalizePolarity(mItem.polarity) : undefined,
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
  if (!res) return `- Card "${card.id}" (${card.title}, kind=${card.kind}): pending`;
  if (res.error) return `- Card "${card.id}" (${card.title}, kind=${card.kind}): ERROR: ${res.error}`;
  return (
    `- Card "${card.id}" (${card.title}, kind=${card.kind}): OK, ${res.totalRows}${res.truncated ? '+' : ''} rows ` +
    `(columns: ${res.columns.join(', ')})`
  );
}

function formatTabResponse(tab: CustomTabState): string {
  const hasErrors = tab.cards.some((c) => Boolean(c.result?.error));
  const lines = [
    hasErrors
      ? `Tab "${tab.id}" (${tab.title}) updated at /agentprof/${tab.key}, but some card queries failed. Fix the SQL and call upsert_agentprof_tab or upsert_agentprof_card again:`
      : `OK: Tab "${tab.id}" (${tab.title}) is open at /agentprof/${tab.key} with ${tab.cards.length} ${tab.cards.length === 1 ? 'card' : 'cards'}:`,
    ...tab.cards.map(formatCardStatus),
  ];
  return lines.join('\n');
}

export function registerAgentProfIntellettoTools(
  registrar: IntellettoToolRegistrar,
  trace: Trace,
): void {
  const store = getCustomTabStore(trace);

  registrar.registerTool({
    name: 'upsert_agentprof_tab',
    description:
      'Create or replace a custom tab on the Agent Profiler Overview page ' +
      'containing one or more custom cards ("table", "metrics" scorecard, or ' +
      '"bars" comparison). Use this when the user asks to add a custom tab, ' +
      'compare sessions or tools, or build a custom dashboard on the ' +
      'Agent Profiler page. All card SQL queries are validated immediately; ' +
      'if any query fails, the error is returned so you can fix the SQL and ' +
      'call the tool again.\n\n' +
      AGENTPROF_SQL_REFERENCE,
    mutating: true,
    shape: {
      tabId: z
        .string()
        .optional()
        .describe(
          'Stable slug for the custom tab (e.g. "session-comparison"). Reusing ' +
            'the same tabId updates the existing tab in place.',
        ),
      title: z
        .string()
        .optional()
        .describe('Tab title shown in the Agent Profiler tab bar.'),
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
          'Whether to switch the Agent Profiler view to this tab ' +
            'immediately (defaults to true).',
        ),
      cards: z
        .array(cardInputSchema)
        .optional()
        .describe('Cards ("table", "metrics", or "bars") to render in the tab.'),
      card: cardInputSchema
        .optional()
        .describe('Optional single card (convenience alternative to `cards`).'),
    },
    callback: async ({tabId, title, tabTitle, icon, tabIcon, activate, cards, card}) => {
      const rawCards = cards ?? (card ? [card] : []);
      if (rawCards.length === 0) {
        throw new Error('Pass at least one card in `cards` (or `card`) to upsert_agentprof_tab.');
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
      if (activate !== false) navigate(trace, `/agentprof/${tab.key}`);
      trace.raf?.scheduleFullRedraw?.();

      return formatTabResponse(tab);
    },
  });

  registrar.registerTool({
    name: 'upsert_agentprof_card',
    description:
      'Add or update a single card ("table", "metrics", or "bars") inside a ' +
      'custom tab on the Agent Profiler page (creating the tab if it does ' +
      'not exist yet). Use this to append a new card to an existing custom ' +
      'tab or to fix/edit one card without resending the other cards.',
    mutating: true,
    shape: {
      tabId: z.string().describe('Target custom tab slug (e.g. "session-comparison").'),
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
          'Whether to switch the Agent Profiler view to this tab ' +
            '(defaults to true).',
        ),
      card: cardInputSchema.describe('The card to add or update in the tab.'),
    },
    callback: async ({tabId, title, tabTitle, icon, tabIcon, activate, card}) => {
      const normalizedCard = normalizeCardInput(card, 0);
      const {tab, card: updatedCard} = await store.upsertCard(trace.engine, {
        tabId,
        tabTitle: title ?? tabTitle,
        tabIcon: icon ?? tabIcon,
        card: normalizedCard,
      });
      if (activate !== false) navigate(trace, `/agentprof/${tab.key}`);
      trace.raf?.scheduleFullRedraw?.();

      if (updatedCard.result?.error) {
        return (
          `Card "${updatedCard.id}" updated on tab "${tab.id}", but its SQL query failed. ` +
          `Fix the SQL and call upsert_agentprof_card again:\n` +
          formatCardStatus(updatedCard)
        );
      }
      return (
        `OK: Card "${updatedCard.id}" on tab "${tab.id}" (/agentprof/${tab.key}) is ready.\n` +
        formatCardStatus(updatedCard)
      );
    },
  });

  registrar.registerTool({
    name: 'remove_agentprof_tab',
    description:
      'Remove a custom tab (or a single card within a custom tab when ' +
      '`cardId` is specified) from the Agent Profiler Overview page.',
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
      if (!existingTab) return `No custom tab "${tabId}" found.`;
      const activeCtx = getOverviewActiveContext(trace);
      if (cardId !== undefined && cardId.trim() !== '') {
        const removed = store.removeCard(normTabId, cardId);
        if (!removed) return `No card "${cardId}" found on custom tab "${existingTab.id}".`;
        if (!store.getTab(normTabId) && activeCtx.activeTabKey === existingTab.key) {
          navigate(trace, '/agentprof/summary');
        }
        trace.raf?.scheduleFullRedraw?.();

        return `OK: Removed card "${cardId}" from tab "${existingTab.id}".`;
      }
      store.removeTab(normTabId);
      if (activeCtx.activeTabKey === existingTab.key) navigate(trace, '/agentprof/summary');
      trace.raf?.scheduleFullRedraw?.();

      return `OK: Removed custom tab "${existingTab.id}".`;
    },
  });

  registrar.registerContextProvider({
    id: 'dev.agentprof.Agentprof#overview',
    description: `Agent Profiler overview context (kind "agentprof_overview"):
- "selectedProfile" gives the profile currently focused in the Overview ("captureId", "session", "harness", "model").
- "baselineProfile" gives the profile pinned as the comparison baseline, if any.
- "profiles" lists all profiles in the trace ("captureId", "session", "harness", "model").
- "activeTab" is the tab key currently shown on the Agent Profiler page ("summary", "turns", "tools", "sessions", "context", or a custom tab key "custom:<slug>").
- "customTabs" lists any custom tabs and cards created via upsert_agentprof_tab or upsert_agentprof_card so they can be updated or removed by id.

${AGENTPROF_SQL_REFERENCE}`,
    getContext() {
      const ctx = getOverviewActiveContext(trace);
      const customTabs = store.listTabs();
      const sessions = ctx.sessions ?? [];
      if (sessions.length === 0 && ctx.baselineCaptureId === undefined && customTabs.length === 0) {
        return undefined;
      }
      const selectedSession = ctx.selectedCaptureId === undefined
        ? undefined
        : sessions.find((s) => s.captureId === ctx.selectedCaptureId);
      const summaryParts: string[] = [];
      if (selectedSession) summaryParts.push(`profile ${selectedSession.harness} (${selectedSession.model})`);
      else if (sessions.length > 0) summaryParts.push(`${sessions.length} profile${sessions.length === 1 ? '' : 's'}`);
      if (ctx.baselineCaptureId !== undefined && ctx.baselineCaptureId !== ctx.selectedCaptureId) {
        summaryParts.push(`vs baseline ${ctx.baselineCaptureId}`);
      }
      if (customTabs.length > 0) {
        summaryParts.push(`${customTabs.length} custom ${customTabs.length === 1 ? 'tab' : 'tabs'}`);
      }
      const baselineSession = ctx.baselineCaptureId === undefined
        ? undefined
        : sessions.find((s) => s.captureId === ctx.baselineCaptureId);
      const formatProfile = (s: typeof sessions[number]) => ({
        captureId: s.captureId,
        session: s.session,
        harness: s.harness,
        model: s.model,
      });
      return {
        summary: summaryParts.join(' · ') || 'Agent Profiler',
        data: {
          kind: 'agentprof_overview',
          activeTab: ctx.activeTabKey ?? 'summary',
          selectedProfile: selectedSession
            ? formatProfile(selectedSession)
            : ctx.selectedCaptureId !== undefined
              ? {captureId: ctx.selectedCaptureId}
              : undefined,
          baselineProfile: baselineSession
            ? formatProfile(baselineSession)
            : ctx.baselineCaptureId !== undefined
              ? {captureId: ctx.baselineCaptureId}
              : undefined,
          profiles: sessions.map(formatProfile),
          customTabs: customTabs.map((t) => ({
            tabId: t.id,
            title: t.title,
            route: `/agentprof/${t.key}`,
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
