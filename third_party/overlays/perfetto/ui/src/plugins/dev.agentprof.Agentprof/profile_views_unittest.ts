// SPDX-License-Identifier: Apache-2.0
// Every agent profile card, drawn as in the UI and as in an evidence report.
import {expect, test, vi} from 'vitest';
import type {ViewHost} from '../../core/embedder/agentprof_view_host';
import {drawView, liveHost, onlyIn, reportHost} from '../../core/embedder/agentprof_view_testing';
import {formatCostUsd} from './profile_format';
import {claudeSession, piSession, profileData, profileRows, PROMPT, turnRow} from './profile_testing';
import {ProfileViews, type ProfileActions, type ProfileScope} from './profile_views';

type Card = Exclude<{[K in keyof ProfileViews]: ProfileViews[K] extends () => unknown ? K : never}[keyof ProfileViews], 'reset' | 'baselineRowFor'>;

const SCOPE: ProfileScope = {data: profileData(), profiles: [piSession, claudeSession], profileId: 1, deltaMode: 'both'};

function draw(host: ViewHost, card: Card, scope: Partial<ProfileScope> = {}, actions?: ProfileActions) {
  const views = new ProfileViews(host, actions);
  views.show({...SCOPE, ...scope});
  return drawView(host, () => views[card]());
}

const actions = () => ({openTab: vi.fn(), setBaseline: vi.fn(), retryTurns: vi.fn()});
const LINK = {ui: `[Open prompt: ${PROMPT}]`, report: '[Copy the event ID of this prompt]'};
const SESSIONS = 'Sessions in this profile. Expand a session for its details and subagent sessions.';

// What each side shows that the other doesn't, with all rows open. The type
// requires every card.
const CARDS: Readonly<Record<Card, {shows: string[]; ui?: string[]; report?: string[]}>> = {
  overviewCard: {shows: ['10.00 s', 'model-a', '$0.042'], ui: ['[Explore sessions]', LINK.ui], report: [LINK.report]},
  activityCard: {shows: ['Model responses only: 5.90 s']},
  costCard: {shows: ['$0.042', 'Cache write: $0.020', 'compactions and helper model calls'], ui: ['[Explore sessions]']},
  contextSummaryCard: {shows: ['Conversation'], ui: ['[Explore context]']},
  modelsCard: {shows: ['150.5 ms'], ui: ['[Explore turns]']},
  topToolsCard: {shows: ['bash', '75.0%'], ui: ['[Explore tools]']},
  parallelCard: {shows: ['Up to 2 tools ran at once.']},
  hostCard: {shows: ['500.0 ms'], ui: ['[Explore system]']},
  healthCard: {shows: ['Lane overflows', '1 child sessions have no retained recording']},
  turnComparisonCard: {shows: []},
  unassignedTurnsNote: {shows: ['3 operations'],
    ui: ['3 operations could not be attributed unambiguously to a turn. Inspect them in the full timeline.'],
    report: ['3 operations could not be attributed unambiguously to a turn. Inspect them in the trace.']},
  responsesCard: {shows: ['3.00 s']},
  toolSummaryCard: {shows: ['bash', '300.0 ms']},
  scriptsCard: {shows: ['codemode', 'read'], ui: ['[Open script in timeline]'], report: ['[Copy the event ID of script]']},
  toolProcessesCard: {shows: ['bash', 'child']},
  toolCallsCard: {shows: ['bash', '120.5 ms', 'secret output']},
  contextCard: {shows: ['5,000', 'Tool result'],
    ui: ['Inspect up to the latest 2,000 observations and 500 largest item changes. The timeline retains all data.', '[Open bash in timeline]'],
    report: ['Inspect up to the latest 2,000 observations and 500 largest item changes. The trace retains all data.', '[Copy the event ID of bash]']},
  systemCard: {shows: ['10.4%', 'Kernel sched']},
  processGroupsCard: {shows: ['Processes by program', 'bash']},
  toolSystemSummaryCard: {shows: ['Tool system summary', '114.0 ms']},
  processesCard: {shows: ['harness', 'child']},
  threadsCard: {shows: ['main', '450.0 ms']},
  toolSystemCard: {shows: ['bash,node']},
  sessionsCard: {shows: ['Subagent sessions', 'Reviewer'],
    ui: [`${SESSIONS} Use the Profile menu above to switch profiles or set a baseline.`, LINK.ui, `[Set session ${piSession.session} as baseline]`],
    report: [SESSIONS, LINK.report]},
};

test.each(Object.entries(CARDS))('%s shows the same in the UI and in a report', async (name, {shows, ui = [], report = []}) => {
  const card = name as Card;
  const live = draw(liveHost().host, card, {}, actions());
  const saved = draw(reportHost(), card);
  await live.openAllRows();
  await saved.openAllRows();
  for (const text of shows) expect(saved.root.textContent).toContain(text);
  expect(onlyIn(live.content(), saved.content())).toEqual(ui);
  expect(onlyIn(saved.content(), live.content())).toEqual(report);
  expect(saved.root.innerHTML).not.toMatch(/timeline|Explore|as baseline/i);
});

test('comparing with another profile shows the same differences in both', () => {
  const baseline = {
    baselineCaptureId: 3,
    data: profileData({turns: [turnRow]}),
    baselineData: profileData({
      activity: [{...profileRows.activity![0]!, models_only_ms: 8850}],
      turn_summary: [{...profileRows.turn_summary![0]!, root_capture_id: 3n, total_turn_ms: 15000, avg_turn_ms: 15000,
        models_only_ms: 9000, tools_only_ms: 1000, model_calls: 4n, tools: 3n, cost_usd: 0.068,
        avg_responses_per_turn: 4, avg_tools_per_turn: 3}],
      turns: [{...turnRow, prompt_id: 200n, capture_id: 3n, root_capture_id: 3n, duration_ms: 15000,
        display_end_ts: (turnRow.start_ts as bigint) + 15_000_000_000n, models_only_ns: 9_000_000_000n,
        tools_only_ns: 1_000_000_000n, model_calls: 4n, tools: 3n, cost_usd: 0.068}],
      system_summary: [{...profileRows.system_summary![0]!, root_capture_id: 3n, harness_cpu_ms: 900, child_cpu_ms: 600,
        total_cpu_ms: 1500, runnable_delay_ms: 200, uninterruptible_ms: 100, wait_ms: 300, child_processes: 10n,
        peak_tree_rss_bytes: 900000000, host_cpu_busy_pct: 25.0, min_mem_available_pct: 55.0}],
      system_process_groups: [{...profileRows.system_process_groups![1]!, root_capture_id: 3n, instances: 4n,
        running_ms: 600, peak_rss_bytes: 16000000}],
      system_tool_summary: [{...profileRows.system_tool_summary![0]!, calls: 3n, cpu_ms: 300, child_cpu_ms: 250,
        uninterruptible_ms: 40, spawned_children: 6n}],
      system_turns: [{...profileRows.system_turns![0]!, prompt_id: 200n, harness_cpu_ms: 900, child_cpu_ms: 600}],
    }),
  };
  for (const card of ['overviewCard', 'activityCard', 'costCard', 'contextSummaryCard', 'modelsCard', 'toolSummaryCard',
    'hostCard', 'turnComparisonCard', 'systemCard', 'processGroupsCard', 'toolSystemSummaryCard'] as const) {
    const without = draw(reportHost(), card).content();
    const live = draw(liveHost().host, card, baseline).content();
    const saved = draw(reportHost(), card, baseline).content();
    expect(onlyIn(live, saved).filter((text) => text !== LINK.ui)).toEqual([]);
    expect(onlyIn(saved, without), card).not.toEqual([]);
  }
  const headline = draw(reportHost(), 'overviewCard', baseline).root;
  expect(headline.querySelector('.ap-delta--better')?.textContent).toContain('+10');
  const turnsCmp = draw(reportHost(), 'turnComparisonCard', baseline).root;
  expect(turnsCmp.textContent).toContain('How do turns compare?');
  expect(turnsCmp.querySelectorAll('.ap-compare-bars-stack').length).toBe(1);
  expect(turnsCmp.querySelectorAll('.ap-delta--better').length).toBeGreaterThan(0);
  const sysCmp = draw(reportHost(), 'systemCard', baseline).root;
  expect(sysCmp.querySelectorAll('.ap-compare-bars-stack').length).toBe(1);
  expect(sysCmp.querySelectorAll('.ap-delta--better').length).toBeGreaterThan(0);
  const procCmp = draw(reportHost(), 'processGroupsCard', baseline).root;
  expect(procCmp.textContent).toContain('bash');
  expect(procCmp.querySelectorAll('.ap-delta--better').length).toBeGreaterThan(0);
});

test('left-out text is not shown as missing from the recording', () => {
  const slow = profileRows.slow!.map((row) => ({...row, intent: null, arguments: null, output: null}));
  const cell = (scope: Partial<ProfileScope>) =>
    draw(reportHost(), 'toolCallsCard', {data: profileData({slow}), ...scope}).root.querySelector('.ap-description-missing')?.textContent;
  expect(cell({contentOmitted: true})).toBe('Not included');
  expect(cell({})).toBe('Not recorded');
});

test('links and buttons use the host and the page around the card', async () => {
  const host = reportHost();
  await draw(host, 'overviewCard').click('Copy the event ID of this prompt');
  expect(host.open).toHaveBeenCalledWith({id: 100});

  const {host: live, trace} = liveHost();
  const page = actions();
  await draw(live, 'overviewCard', {}, page).click(`Open prompt: ${PROMPT}`);
  expect(trace.selection.selectSqlEvent).toHaveBeenCalledWith('slice', 100, {scrollToSelection: true});
  await draw(live, 'modelsCard', {}, page).click('Explore turns');
  expect(page.openTab).toHaveBeenCalledWith('Turns');
  await draw(live, 'sessionsCard', {}, page).click(/^Set session/);
  expect(page.setBaseline).toHaveBeenCalledWith(1);
  await draw(live, 'sessionsCard', {baselineCaptureId: 1}, page).click(/^Remove baseline/);
  expect(page.setBaseline).toHaveBeenLastCalledWith(undefined);
});

test('a section says when it is loading, failed, or was not recorded', () => {
  const models = (state: object) => draw(liveHost().host, 'modelsCard', {data: {...profileData(), models: state}}).root.textContent;
  expect(models({})).toContain('Reading the trace…');
  expect(models({error: 'no such table'})).toContain('Could not read this section: no such table');
  expect(models({rows: []})).toContain('Not recorded in this trace.');
});

test.each(Object.keys(CARDS))('%s looks the same when it is drawn again from its saved state', async (name) => {
  const card = name as Card;
  const {host} = liveHost();
  const before = draw(host, card);
  const headers = [...before.root.querySelectorAll('.ap-sortable')].map((header) => header.textContent!.trim());
  for (const header of headers.slice(-1)) await before.click(header);
  await before.openAllRows();
  expect(draw(host, card).root.innerHTML).toBe(before.root.innerHTML);
});

test('the context view keeps its session, sample and filters', async () => {
  const {host} = liveHost();
  const before = draw(host, 'contextCard');
  const choose = async (triggerLabel: string, optionLabel: string) => {
    const trigger = before.root.querySelector<HTMLButtonElement>(`[aria-label="${triggerLabel}"]`)!;
    trigger.click();
    await before.redraw();
    const option = document.body.querySelector<HTMLButtonElement>(
      `.ap-select-menu [role="menuitemradio"][aria-label="${optionLabel}"]`,
    )!;
    option.click();
    await before.redraw();
  };
  await choose('Context order', 'Time');
  await choose('Context category', 'Tool results');
  before.root.querySelector<SVGElement>('.ap-context-chart g')!.dispatchEvent(new Event('click'));
  await before.redraw();
  const after = draw(host, 'contextCard');
  expect(after.root.innerHTML).toBe(before.root.innerHTML);
  expect(after.root.querySelector('[aria-label="Context order"]')?.getAttribute('title')).toBe('Time');
  expect(after.root.querySelector('[aria-label="Context category"]')?.getAttribute('title')).toBe('Tool results');
});

test('sorting and open rows last until the views are reset', async () => {
  const views = new ProfileViews(reportHost());
  views.show(SCOPE);
  const card = drawView(reportHost(), () => views.toolSummaryCard());
  const first = () => card.root.querySelector('tbody tr')?.textContent;
  expect(first()).toContain('bash');
  await card.click('Longest completed');
  await card.click('Longest completed');
  expect(first()).toContain('read');
  views.show({...SCOPE});
  await card.redraw();
  expect(first()).toContain('read');
  views.reset();
  await card.redraw();
  expect(first()).toContain('bash');
});

test('partial prompt token coverage is shown in session summary and details', async () => {
  const partialRun = {...piSession, prompt_tokens: 960, prompt_samples: 1n, responses: 2n};
  const overview = draw(reportHost(), 'overviewCard', {data: profileData({runs: [partialRun]})});
  expect(overview.root.textContent).toContain('Prompt tokens');
  expect(overview.root.textContent).toContain('Cache read');
  expect(overview.root.textContent).toContain('960 (1/2 responses)');
  const sessions = draw(reportHost(), 'sessionsCard', {data: profileData({sessions: [partialRun]})});
  await sessions.openAllRows();
  expect(sessions.root.textContent).toContain('960 (1/2 responses)');
});

test('context cache strip renders lost causes, model_change markers, comparison and deterministic link only', async () => {
  const t0 = 1_000_000_000_000_000_000n;
  const cacheRows = [
    {event_id: 501n, capture_id: 1n, root_capture_id: 1n, session: piSession.session!, ts: t0 + 1_000_000_000n,
      end_ts: t0 + 2_000_000_000n, provider: 'example', model: 'model-a', query_source: null, request_id: null,
      prompt_tokens: 10000n, prompt_tokens_basis: 'recorded', cache_read_tokens: 0n, cache_write_tokens: 10000n,
      prev_prompt_tokens: null, reusable_tokens: null, raw_cache_gap: null, lost_tokens: null, new_tokens: 10000n,
      idle_gap_ms: null, prior_cache_seen: 0n, cache_loss_cause: null},
    {event_id: 502n, capture_id: 1n, root_capture_id: 1n, session: piSession.session!, ts: t0 + 5_000_000_000n,
      end_ts: t0 + 6_000_000_000n, provider: 'example', model: 'model-b', query_source: null, request_id: null,
      prompt_tokens: 11000n, prompt_tokens_basis: 'recorded', cache_read_tokens: 0n, cache_write_tokens: 11000n,
      prev_prompt_tokens: null, reusable_tokens: null, raw_cache_gap: null, lost_tokens: null, new_tokens: 11000n,
      idle_gap_ms: null, prior_cache_seen: 0n, cache_loss_cause: 'model_change'},
    {event_id: 503n, capture_id: 1n, root_capture_id: 1n, session: piSession.session!, ts: t0 + 9_000_000_000n,
      end_ts: t0 + 10_000_000_000n, provider: 'example', model: 'model-b', query_source: null, request_id: null,
      prompt_tokens: 12000n, prompt_tokens_basis: 'recorded', cache_read_tokens: 2000n, cache_write_tokens: 10000n,
      prev_prompt_tokens: 11000n, reusable_tokens: 11000n, raw_cache_gap: 9000n, lost_tokens: 9000n, new_tokens: 1000n,
      idle_gap_ms: 3000, prior_cache_seen: 1n, cache_loss_cause: 'unexplained'},
    {event_id: 504n, capture_id: 1n, root_capture_id: 1n, session: piSession.session!, ts: t0 + 15_000_000_000n,
      end_ts: t0 + 16_000_000_000n, provider: 'example', model: 'model-b', query_source: null, request_id: null,
      prompt_tokens: 6000n, prompt_tokens_basis: 'recorded', cache_read_tokens: 1000n, cache_write_tokens: 5000n,
      prev_prompt_tokens: 12000n, reusable_tokens: 6000n, raw_cache_gap: 5000n, lost_tokens: 5000n, new_tokens: 0n,
      idle_gap_ms: 5000, prior_cache_seen: 1n, cache_loss_cause: 'compaction'},
  ];
  const baseCacheRows = [
    {...cacheRows[0]!, capture_id: 3n, root_capture_id: 3n, cache_read_tokens: 0n, lost_tokens: null, new_tokens: 10000n},
    {...cacheRows[2]!, event_id: 602n, capture_id: 3n, root_capture_id: 3n, cache_read_tokens: 10000n, lost_tokens: 0n,
      new_tokens: 2000n, cache_loss_cause: null},
  ];
  const {host} = liveHost();
  const card = draw(host, 'contextCard', {
    data: profileData({context_cache: cacheRows}),
    baselineCaptureId: 3,
    baselineData: profileData({
      context_latest: [{...profileData().context_latest!.rows![0]!, capture_id: 3n, root_capture_id: 3n}],
      context_snapshots: [{...profileData().context_snapshots!.rows![1]!, capture_id: 3n, root_capture_id: 3n}],
      context_history: [{...profileData().context_history!.rows![1]!, capture_id: 3n, root_capture_id: 3n}],
      context_cache: baseCacheRows,
    }),
  });
  expect(card.root.querySelectorAll('.ap-context-cache__bar').length).toBe(4);
  expect(card.root.querySelectorAll('.ap-context-cache__marker--model-change').length).toBe(1);
  expect(card.root.querySelectorAll('.ap-context-cache__bar[data-cause="unexplained"]').length).toBe(1);
  expect(card.root.querySelectorAll('.ap-context-cache__bar[data-cause="compaction"]').length).toBe(1);
  expect(card.root.querySelector('.ap-context-cache__compare')?.textContent).toContain('Lost reusable tokens');
  expect(card.root.querySelector('.ap-context-cache__compare')?.textContent).toContain('14,000');
  expect(card.root.querySelector('.ap-context-cache__compare')?.textContent).toContain('Cached share');
  // Clicking the unexplained-loss bar reveals its detail including cache_write_tokens.
  const bars = card.root.querySelectorAll<SVGElement>('.ap-context-cache__bar');
  bars[2]!.dispatchEvent(new Event('click'));
  await card.redraw();
  expect(card.root.querySelector('.ap-context-cache__detail')?.textContent).toContain('9,000 lost (unexplained)');
  expect(card.root.querySelector('.ap-context-cache__detail')?.textContent).toContain('10,000 cache write');
  // Latest snapshot (402) has linked_response_id=502 -> shows deterministic linked cache line.
  expect(card.root.querySelector('.ap-context-linked-cache')?.textContent).toContain('model change');
  // Snapshot 401 has linked_response_id=null -> omits linked response cache line.
  card.root.querySelector<SVGElement>('.ap-context-chart g')!.dispatchEvent(new Event('click'));
  await card.redraw();
  expect(card.root.querySelector('.ap-context-linked-cache')).toBeNull();
});

test('formatCostUsd formats missing, zero, sub-cent, sub-dollar and dollar values', () => {
  expect(formatCostUsd(null)).toBe('Not recorded');
  expect(formatCostUsd(undefined)).toBe('Not recorded');
  expect(formatCostUsd(0)).toBe('$0.00');
  expect(formatCostUsd(0.00004)).toBe('<$0.0001');
  expect(formatCostUsd(0.0042)).toBe('$0.0042');
  expect(formatCostUsd(0.142)).toBe('$0.142');
  expect(formatCostUsd(1.45)).toBe('$1.45');
  expect(formatCostUsd(1234.5)).toBe('$1,234.50');
  expect(formatCostUsd(-0.041)).toBe('−$0.041');
});

test('unpriced traces hide all cost UI elements', async () => {
  const noCost = {
    cost_usd: null, cost_input_usd: null, cost_output_usd: null,
    cost_cache_read_usd: null, cost_cache_write_usd: null, auxiliary_cost_usd: null, cost_samples: 0n,
  };
  const unpricedPi = {...piSession, ...noCost};
  const unpricedClaude = {...claudeSession, ...noCost};
  const unpricedData = profileData({
    runs: [unpricedPi],
    sessions: [unpricedPi],
    models: [{...profileRows.models![0]!, ...noCost}],
    responses: [{...profileRows.responses![0]!, cost_usd: null}],
    context_cache: profileRows.context_cache!.map((r) => ({...r, ...noCost})),
  });
  const scope: Partial<ProfileScope> = {data: unpricedData, profiles: [unpricedPi, unpricedClaude]};
  expect(draw(reportHost(), 'costCard', scope).root.textContent).toBe('');
  const overview = draw(reportHost(), 'overviewCard', scope).root.textContent!;
  expect(overview).not.toContain('TOTAL COST');
  expect(overview).not.toContain('Cost');
  expect(draw(reportHost(), 'modelsCard', scope).root.textContent).not.toContain('Cost');
  expect(draw(reportHost(), 'responsesCard', scope).root.textContent).not.toContain('Cost');
  const sessions = draw(reportHost(), 'sessionsCard', scope);
  await sessions.openAllRows();
  expect(sessions.root.textContent).not.toContain('Cost');
  expect(sessions.root.textContent).not.toContain('Input cost');
});

test('sessions details show individual cost component facts without duplicating total cost', async () => {
  const sessions = draw(reportHost(), 'sessionsCard');
  await sessions.openAllRows();
  const labels = [...sessions.root.querySelectorAll('.ap-session-fact .ap-label')].map((el) => el.textContent);
  expect(labels).toContain('Input cost');
  expect(labels).toContain('Cache write cost');
  expect(labels).toContain('Cache read cost');
  expect(labels).toContain('Output cost');
  expect(labels).toContain('Compaction / helper cost');
  expect(labels).not.toContain('Recorded cost');
  expect(labels).not.toContain('Cost breakdown');
});

test('costCard handles partial coverage and unsplit cost-only recordings', () => {
  const unsplit = {
    ...piSession,
    cost_usd: 0.125, cost_input_usd: null, cost_output_usd: null,
    cost_cache_read_usd: null, cost_cache_write_usd: null, auxiliary_cost_usd: null,
    cost_samples: 1n, responses: 2n,
  };
  const card = draw(reportHost(), 'costCard', {
    data: profileData({runs: [unsplit]}),
    profiles: [unsplit],
  }).root.textContent!;
  expect(card).toContain('$0.125');
  expect(card).toContain('Per-category cost breakdown');
  expect(card).toContain('1 of 2 assistant responses');
});
