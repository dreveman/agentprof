// SPDX-License-Identifier: Apache-2.0

import m from 'mithril';
import {expect, test} from 'vitest';
import type {ViewHost} from '../../core/embedder/agentprof_view_host';
import type {SqlValue} from '../../trace_processor/query_result';
import {viewState} from '../../core/embedder/agentprof_view_state';
import {StageTable} from './stage_table';

type Row = Record<string, SqlValue>;
const host = {live: true} as ViewHost;

function mount(rows: Row[]) {
  const root = document.createElement('div');
  const state = viewState(host, 'stages');
  const draw = () => m.render(root, m(StageTable, {host, rows, state}));
  draw();
  return {
    root,
    draw,
    click(label: string) {
      const target = [...root.querySelectorAll<HTMLElement>('button, th')].find(
        (el) => (el.getAttribute('aria-label') ?? el.textContent) === label,
      );
      if (!target) throw new Error(`No ${label}`);
      target.click();
      draw();
    },
    column(header: string, table: string) {
      const element = [...root.querySelectorAll(table)].at(-1)!;
      const index = [...element.querySelectorAll('th')].findIndex(
        (th) => th.textContent === header,
      );
      return [...element.querySelectorAll('tbody > tr')].map((row) => {
        const cell = row.children[index];
        return cell?.textContent?.replace(/^(chevron_right|expand_more)/, '');
      });
    },
  };
}

test('kernels are aggregated over layers and launches name their layer', () => {
  const rows = Array.from({length: 12}, (_, i): Row => ({
    stage: 'dense_ffn',
    op: 'gate_up_proj',
    layer_id: BigInt(11 - i),
    gpu_ns: BigInt(1000 + i),
    kernels: 1n,
    kernel_id: BigInt(100 + i),
    launch_id: BigInt(200 + i),
    kernel_name: 'gemm',
    ts: BigInt(10_000 * i),
  }));
  const {root, draw, click, column} = mount(rows);
  click('Show details for Dense FFN');
  click('Show details for gate_up_proj');
  expect(root.querySelectorAll('.pf-pytorch-kernel-row')).toHaveLength(1);
  expect(root.textContent).not.toContain('Layer');

  root.querySelector<HTMLElement>('.pf-pytorch-kernel-row')!.click();
  draw();
  click('Launch instances');
  const launches = '.pf-pytorch-call-instances table';
  expect(column('Layer', launches)).toEqual(
    Array.from({length: 10}, (_, i) => String(11 - i)),
  );
  click('Layer');
  expect(column('Layer', launches)).toEqual(
    Array.from({length: 10}, (_, i) => String(i)),
  );
});

test('replayed kernels are in the stage table, and say why they have no stage', () => {
  const kernel = {gpu_ns: 1000n, kernels: 1n};
  const resolved = {...kernel, stage: 'attention', gap: null};
  const unresolved = {
    ...kernel,
    stage: 'Unattributed',
    gap: 'unresolved_graph_node',
  };
  const all = mount([resolved, resolved]).root;
  expect(all.querySelectorAll('.ap-stage-section')).toHaveLength(1);
  expect(all.textContent).not.toContain('CUDA graphs');
  const some = mount([resolved, unresolved]).root.textContent;
  expect(some).toContain('1 of 2 kernels ran in CUDA graphs');
});

test('stages and operations default to execution order with Unattributed last, and re-sort by GPU work or First seen', () => {
  const rows: Row[] = [
    // Unattributed prologue kernel runs before embedding, yet must stay pinned last in First seen order.
    {stage: 'Unattributed', gap: 'missing_stage_scope', gpu_ns: 50_000n, kernels: 1n, kernel_id: 1n, launch_id: 1n, kernel_name: 'k0', ts: 900_000n},
    {stage: 'embedding', op: 'vocab_embedding', gpu_ns: 18_000n, kernels: 1n, kernel_id: 2n, launch_id: 2n, kernel_name: 'k1', ts: 1_000_000n},
    // Unlabelled operation inside attention starts before attn_prepare, yet must render as Unattributed last without First seen.
    {stage: 'attention', op: null, gpu_ns: 40_000n, kernels: 1n, kernel_id: 7n, launch_id: 7n, kernel_name: 'k6', ts: 1_100_000n},
    {stage: 'attention', op: 'qkv_projection', gpu_ns: 8_000_000n, kernels: 1n, kernel_id: 3n, launch_id: 3n, kernel_name: 'k2', ts: 1_500_000n},
    {stage: 'attention', op: 'attn_prepare', gpu_ns: 700_000n, kernels: 1n, kernel_id: 4n, launch_id: 4n, kernel_name: 'k3', ts: 1_200_000n},
    {stage: 'dense_ffn', op: 'gate_up_proj', gpu_ns: 100_000_000n, kernels: 1n, kernel_id: 5n, launch_id: 5n, kernel_name: 'k4', ts: 6_000_000n},
    {stage: 'lm_head', op: 'logits_processor', gpu_ns: 1_300_000n, kernels: 1n, kernel_id: 6n, launch_id: 6n, kernel_name: 'k5', ts: 143_000_000n},
  ];
  const {click, column} = mount(rows);
  const stageTable = '.ap-stage-section > .pf-pytorch-workload-table-wrap > table';
  expect(column('Stage', stageTable)).toEqual(['Embedding', 'Attention', 'Dense FFN', 'LM head', 'Unattributed']);
  expect(column('First seen', stageTable)).toEqual(['+0.0 ms', '+100µs', '+5.00 ms', '+142.0 ms', '—']);

  // Click Summed GPU work to sort by time descending, then click First seen to return to execution order.
  click('Summed GPU work');
  expect(column('Stage', stageTable)).toEqual(['Dense FFN', 'Attention', 'LM head', 'Unattributed', 'Embedding']);
  click('First seen');
  expect(column('Stage', stageTable)).toEqual(['Embedding', 'Attention', 'Dense FFN', 'LM head', 'Unattributed']);

  // Expanding Attention shows operations in execution order with Unattributed pinned last and no First seen time.
  click('Show details for Attention');
  const opTable = '.pf-pytorch-session-table--subagents';
  expect(column('Operation', opTable)).toEqual(['attn_prepare', 'qkv_projection', 'Unattributed']);
  expect(column('First seen', opTable)).toEqual(['+0.0 ms', '+300µs', '—']);
});

test('a kernel that recorded its stages counts in each of them, and its operations open their own events', () => {
  const kernel = {kernel_id: 9n, launch_id: 8n, kernel_name: 'decode_step'};
  const rows: Row[] = [
    {...kernel, stage: 'attention', op: 'qkv_projection', layer_id: 0n, gpu_ns: 300n, kernels: 0n, event_id: 20n, ts: 100n},
    {...kernel, stage: 'waiting', op: 'after qkv_projection', layer_id: 0n, gpu_ns: 100n, kernels: 0n, event_id: 20n, ts: 100n},
    {...kernel, stage: 'attention', op: 'qkv_projection', layer_id: 1n, gpu_ns: 200n, kernels: 0n, event_id: 21n, ts: 900n},
    {...kernel, stage: 'dense_ffn', op: 'down_proj', layer_id: 0n, gpu_ns: 350n, kernels: 0n, event_id: 22n, ts: 500n},
    {...kernel, stage: 'Unattributed', gap: 'in_kernel_events', gpu_ns: 50n, kernels: 1n, event_id: 9n, ts: 90n},
  ];
  const {root, draw, click, column} = mount(rows);
  const stages = '.ap-stage-section > .pf-pytorch-workload-table-wrap > table';
  expect(column('Stage', stages)).toEqual(['Attention', 'Dense FFN', 'Waiting', 'Unattributed']);
  expect(column('Kernels', stages)).toEqual(['1', '1', '1', '1']);
  expect(root.textContent).toContain('average over its workers');

  click('Show details for Attention');
  click('Show details for qkv_projection');
  root.querySelector<HTMLElement>('.pf-pytorch-kernel-row')!.click();
  draw();
  click('Launch instances');
  expect(column('Layer', '.pf-pytorch-call-instances table')).toEqual(['0', '1']);
});
