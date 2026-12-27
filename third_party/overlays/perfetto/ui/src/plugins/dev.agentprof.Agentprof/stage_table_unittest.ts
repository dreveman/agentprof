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
      return [...element.querySelectorAll('tbody > tr')].map(
        (row) => row.children[index]?.textContent,
      );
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

test('graph nodes list their layer in capture order and show ten at first', () => {
  const rows = Array.from({length: 12}, (_, i): Row => ({
    graph_key: 'decode',
    stage: 'attention',
    op: 'radix_attention',
    layer_id: BigInt(11 - i),
    kernels: 1n,
    idx: BigInt(50 - i),
    gpu_idx: BigInt(50 - i),
  }));
  const {click, column} = mount(rows);
  click('Show details for Attention');
  click('Show details for radix_attention');
  const nodes = '.ap-stage-graph table';
  const layers = Array.from({length: 12}, (_, i) => String(i));
  expect(column('Layer', nodes)).toEqual(layers.slice(0, 10));
  click('Show all 12 nodes');
  expect(column('Layer', nodes)).toEqual(layers);
  click('Show first 10 nodes');
  expect(column('Layer', nodes)).toHaveLength(10);

  // Recordings without layers have no empty column.
  const plain = mount(rows.map((row) => ({...row, layer_id: null})));
  plain.click('Show details for Attention');
  plain.click('Show details for radix_attention');
  expect(plain.root.textContent).not.toContain('Layer');
});
