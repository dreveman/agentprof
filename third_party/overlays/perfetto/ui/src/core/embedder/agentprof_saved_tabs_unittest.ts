// SPDX-License-Identifier: Apache-2.0
import {SavedTabs} from './agentprof_saved_tabs';
import {memoryStore} from './agentprof_view_state';

const card = {
  id: 'slow', kind: 'table', title: 'Slow tools', sql: 'SELECT 1', defaultLimit: 10,
  columns: [{name: 'dur', format: 'duration_ns'}],
} as const;

test('tabs are saved without their results', () => {
  const store = memoryStore();
  const tabs = new SavedTabs(store, 'test');
  const tab = {
    id: 'tools', key: 'custom:tools', title: 'Tools', icon: 'build',
    cards: [{...card, loading: false, result: {rows: [{secret: 1}]}}],
  };
  tabs.save([tab]);
  expect(JSON.stringify(store.read('test.tabs'))).not.toContain('secret');
  expect(new SavedTabs(store, 'test').load()).toEqual([
    {id: 'tools', title: 'Tools', icon: 'build', cards: [card]},
  ]);
  tabs.save([]);
  expect(store.keys()).toEqual([]);
});

test('damaged tabs and cards are left out', () => {
  const store = memoryStore();
  const load = (value: unknown) => {
    store.write('test.tabs', value);
    return new SavedTabs(store, 'test').load();
  };
  const tab = {id: 'a', title: 'A', icon: 'build', cards: [card]};
  expect(load('x')).toEqual([]);
  expect(load([null, 1, {}, {...tab, id: '../x'}, {...tab, cards: []}, {...tab, title: 1}])).toEqual([]);
  expect(load([{...tab, cards: [card, {...card, sql: 1}, {...card, kind: 'html'}, null]}])).toEqual([tab]);
  expect(load([{...tab, cards: [{...card, columns: [{label: 'x'}, {name: 'dur', extra: 1}]}]}])[0]?.cards[0]?.columns)
    .toEqual([{name: 'dur'}]);
});
