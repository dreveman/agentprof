// SPDX-License-Identifier: Apache-2.0

import m from 'mithril';
import {expect, test} from 'vitest';
import {
  renderProfileLoadProgress,
  renderProfileLoadTimings,
  type ProfileLoadStep,
} from './profile_load_progress';

test('profile progress is indeterminate until work is known, then shows steps without an ETA', () => {
  const root = document.createElement('div');
  const active = {label: 'Discovering profiles', detail: 'Finding captures'};
  m.render(
    root,
    renderProfileLoadProgress({
      title: 'Loading profiles…',
      active,
      elapsedMs: 1200,
    }),
  );
  expect(
    root.querySelector('[role="progressbar"]')?.hasAttribute('aria-valuenow'),
  ).toBe(false);
  expect(root.querySelector('.pf-pytorch-loading__indeterminate')).not.toBeNull();
  expect(root.querySelector('.pf-pytorch-loading__fill')).toBeNull();
  expect(root.textContent).toContain('Elapsed 1.20 s');
  expect(root.textContent).toContain(active.detail);

  m.render(
    root,
    renderProfileLoadProgress({
      title: 'Loading profile…',
      active,
      elapsedMs: 1200,
      position: {current: 2, completed: 1, total: 3},
    }),
  );
  expect(
    root.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow'),
  ).toBe('1');
  expect(root.querySelector('.pf-pytorch-loading__indeterminate')).toBeNull();
  expect(
    root.querySelector<HTMLElement>('.pf-pytorch-loading__fill')?.style.width,
  ).toBe('33%');
  expect(root.textContent).toContain('Step 2 of 3 · 33% · 1.20 s');
});

test('completed timing cards show rows and time for each step', () => {
  const root = document.createElement('div');
  const steps: ProfileLoadStep[] = [
    {
      id: 'batches',
      label: 'Linked batches',
      detail: 'Reading linked batches',
      status: 'done',
      durationMs: 1000,
    },
    {
      id: 'waterfall',
      label: 'Recording waterfall',
      detail: 'Computing nesting',
      status: 'done',
      durationMs: 12,
      rows: 4,
    },
  ];
  m.render(root, renderProfileLoadTimings({steps, totalLoadMs: 1012}));
  expect(root.textContent).toContain('Total 1.01 s across 2 steps');
  expect(root.textContent).toContain('2. Recording waterfall');
  expect(root.textContent).toContain('4 rows · 12 ms');
});
