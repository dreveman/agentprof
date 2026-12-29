// SPDX-License-Identifier: Apache-2.0
// The AI workflows must cover what the SQL modules offer, with queries that find
// something in real or generated recordings.
import {expect, test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {agentTrace, trainingTrace} from './bench-sql-traces.ts';
import {packTar} from './tar.ts';

const ROOT = resolve(import.meta.dir, '..');
const STDLIB = join(ROOT, 'stdlib');
const WORKFLOWS = join(ROOT, 'ai/skills');
const files = (dir: string, extension: string) => readdirSync(dir, {recursive: true, encoding: 'utf8'})
  .filter((name) => name.endsWith(extension)).sort().map((name) => ({name, text: readFileSync(join(dir, name), 'utf8')}));

/**
 * Tables, views and functions that no workflow needs, with the reason. If a new one
 * is useful for an analysis, add it to a workflow instead.
 */
const INTERNAL: Readonly<Record<string, string>> = {
  // Building blocks of other tables.
  dev_agentprof_activity: 'intervals behind dev_agentprof_activity_summary',
  dev_agentprof_profile_activity: 'intervals behind dev_agentprof_profile_activity_summary',
  dev_agentprof_capture_markers: 'finds the captures of dev_agentprof_captures',
  dev_agentprof_captures: 'IDs and labels of dev_agentprof_inventory',
  dev_agentprof_configuration: 'configuration in dev_agentprof_inventory',
  dev_agentprof_session_labels: 'labels in dev_agentprof_capture_runs',
  dev_agentprof_counter_tracks: 'names the tracks of dev_agentprof_runtime_samples and dev_agentprof_context_history',
  dev_agentprof_slices: 'all events; the other modules sort them by kind',
  dev_agentprof_slice_capture: 'capture of each event in dev_agentprof_slices',
  dev_agentprof_track_process: 'capture and process of each track',
  dev_agentprof_capture_process_tree: 'processes in dev_agentprof_system_process_summary',
  dev_agentprof_script_children: 'nesting in dev_agentprof_script_calls',
  dev_agentprof_messages: 'nanoseconds and IDs behind dev_agentprof_responses',
  dev_agentprof_turn_prompts: 'bounds of dev_agentprof_turns',
  dev_agentprof_inference_requests: 'joined in dev_agentprof_message_steps',
  dev_agentprof_inference_steps: 'joined in dev_agentprof_message_steps',
  dev_agentprof_linked_steps: 'joined in dev_agentprof_profile_steps',
  dev_agentprof_graph_nodes: 'counted in dev_agentprof_replay_nodes',
  dev_agentprof_stage_work: 'added up in dev_agentprof_step_stages',
  org_pytorch_raw_spans: 'grouped in org_pytorch_spans',
  org_pytorch_span_members: 'processes of org_pytorch_spans',
  org_pytorch_debug_ranks: 'ranks for the UI header; org_pytorch_rank_summary has the rest',
  org_pytorch_rank_cpu_stats: 'joined in org_pytorch_rank_summary',
  org_pytorch_is_collective_kernel: 'is_collective in org_pytorch_kernels',
  dev_agentprof_trace_ids: 'identifies the recording in links of evidence reports',
  dev_agentprof_events: 'times of events in links of evidence reports',
  // The same numbers as another table, in the shape the UI needs.
  dev_agentprof_detected: 'tells the UI whether to open',
  dev_agentprof_sampled_counter_tracks: 'tracks to show in the timeline',
  dev_agentprof_tracks: 'tracks to show in the timeline',
  dev_agentprof_workspace_tracks: 'tracks to show in the timeline',
  dev_agentprof_response_phases: 'slices to show in the timeline',
  dev_agentprof_capture_health: 'diagnostic counters of dev_agentprof_inventory',
  dev_agentprof_recording_health: 'diagnostic counters of dev_agentprof_inventory',
  dev_agentprof_profile_health: 'diagnostic counters of dev_agentprof_inventory',
  dev_agentprof_recording_summary: 'dev_agentprof_profile_summary for the whole trace',
  dev_agentprof_recording_headline: 'dev_agentprof_root_sessions for the whole trace',
  dev_agentprof_tool_concurrency_bins: 'dev_agentprof_profile_tool_concurrency_bins for the whole trace',
  dev_agentprof_models: 'dev_agentprof_profile_models for the whole trace',
  dev_agentprof_tools_overview: 'dev_agentprof_profile_tools for the whole trace',
  dev_agentprof_operation_summary: 'dev_agentprof_tool_summary and dev_agentprof_inventory have more',
  dev_agentprof_context_latest: 'latest snapshot in dev_agentprof_context_summary',
  dev_agentprof_context_observations: 'dev_agentprof_context_snapshots with the harness',
  dev_agentprof_turn_unassigned_totals: 'totals of dev_agentprof_turn_unassigned',
  dev_agentprof_profile_unassigned_totals: 'totals of dev_agentprof_turn_unassigned',
  org_pytorch_accelerator_apis: 'API name for the UI header',
  // Recorded content, which workflows leave out unless it is asked for.
  dev_agentprof_turns_with_prompts: 'dev_agentprof_turns with the prompt text',
  dev_agentprof_context_change_details: 'dev_agentprof_context_changes with the item labels',
};

test('every table, view and function is used in a workflow or known to be internal', () => {
  const text = files(WORKFLOWS, '.md').map((file) => file.text).join('\n');
  const objects = files(STDLIB, '.sql').flatMap((file) =>
    [...file.text.matchAll(/^CREATE PERFETTO (?:TABLE|VIEW|FUNCTION) ([a-z]\w*)/gm)].map((match) => match[1]!));
  expect(objects.length).toBeGreaterThan(130);
  const used = (name: string) => new RegExp(`\\b${name}\\b`).test(text);
  // Use it in a workflow under ai/skills, or add it to INTERNAL above.
  expect(objects.filter((name) => !used(name) && INTERNAL[name] === undefined)).toEqual([]);
  // These are used or gone. Remove them from INTERNAL.
  expect(Object.keys(INTERNAL).filter((name) => used(name) || !objects.includes(name))).toEqual([]);
});

const binary = process.env.PERFETTO_TRACE_PROCESSOR;
test.skipIf(binary === undefined)('every workflow query finds something', () => {
  const queries = files(WORKFLOWS, '.md').flatMap(({name, text}) =>
    [...text.matchAll(/^```sql\n([\s\S]*?)^```$/gm)].flatMap((match) => {
      const line = text.slice(0, match.index).split('\n').length;
      return match[1]!.replace(/--.*$/gm, '').split(';').map((sql) => sql.trim()).filter((sql) => sql !== '')
        .map((sql) => ({where: `${name}:${line}`, sql}));
    }));
  const includes = queries.filter(({sql}) => sql.startsWith('INCLUDE')).map(({sql}) => sql);
  const selects = queries.filter(({sql}) => !sql.startsWith('INCLUDE'));
  expect(selects.length).toBeGreaterThan(70);
  const script = `${[...new Set(includes)].join(';\n')};\n`
    + selects.map(({sql}, index) => `SELECT 'query' AS name, ${index} AS id, count(*) AS rows FROM (${sql});\n`).join('');

  const directory = mkdtempSync(join(tmpdir(), 'agentprof-workflows-'));
  try {
    const example = (path: string) => ({name: path.split('/').at(-1)!, bytes: readFileSync(join(ROOT, 'examples', path))});
    const traces = {
      glimmer: [example('glimmer/glimmer-all-traces.tar')],
      sglang: [example('sglang/TP-0.pftrace')],
      claude: [example('claude-coding/coding.pftrace'), example('claude-coding/coding.system.pftrace')],
      agent: [{name: 'agent.pftrace', bytes: agentTrace(1)}],
      training: [{name: 'training.pftrace', bytes: trainingTrace(1)}],
    };
    const found = new Set<number>();
    for (const [name, members] of Object.entries(traces)) {
      const path = join(directory, `${name}.tar`);
      writeFileSync(path, members[0]!.name.endsWith('.tar') ? members[0]!.bytes : packTar(members));
      const result = spawnSync(binary!, ['query', '--no-agent', '--quiet', '--add-sql-package', `${STDLIB}/dev@dev`,
        '--add-sql-package', `${STDLIB}/org@org`, '-f', '-', path], {input: script, encoding: 'utf8', timeout: 60_000});
      expect(result.status, `${name}: ${result.stderr}`).toBe(0);
      for (const [, id, rows] of result.stdout.matchAll(/^"query",(\d+),(\d+)$/gm)) if (rows !== '0') found.add(Number(id));
    }
    // Fix the query. If the traces miss the data it reads, add it to tools/bench-sql-traces.ts.
    expect(selects.filter((_, index) => !found.has(index))).toEqual([]);
  } finally {
    rmSync(directory, {recursive: true, force: true});
  }
}, 120_000);
