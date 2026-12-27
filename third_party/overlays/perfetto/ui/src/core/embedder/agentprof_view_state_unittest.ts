// SPDX-License-Identifier: Apache-2.0
import {
  isId,
  isOneOf,
  memoryStore,
  viewState,
} from './agentprof_view_state';

test('views with the same name share the state that their host saves', () => {
  const host = {state: memoryStore()};
  viewState(host, 'turns').ids('open').add(3).add(5);
  const turns = viewState(host, 'turns');
  expect([...turns.ids('open')]).toEqual([3, 5]);
  turns.ids('open').toggle(3);
  turns.part(5).value('sort', isOneOf('asc', 'desc'), 'desc').set('asc');
  viewState(host, 'tools').names('open').add('bash');
  expect(host.state.keys()).toEqual(['turns.open', 'turns.5.sort', 'tools.open']);
  turns.clear();
  expect(host.state.keys()).toEqual(['tools.open']);
});

test('without a host that saves state, each view has its own', () => {
  viewState({}, 'turns').ids('open').add(3);
  expect(viewState({}, 'turns').ids('open').size).toBe(0);
});

test('initial values and empty sets are not saved', () => {
  const host = {state: memoryStore()};
  const state = viewState(host, 'view');
  const sort = state.value('sort', isOneOf('asc', 'desc'), 'desc');
  sort.set('asc');
  sort.set('desc');
  state.ids('open').add(1).delete(1);
  state.optional('baseline', isId).set(undefined);
  expect(host.state.keys()).toEqual([]);
});

test('values of the wrong type count as not set', () => {
  const state = memoryStore();
  state.write('view.open', [1, '2', null, 1.5, {}, 4]);
  state.write('view.names', 'x');
  state.write('view.sort', '<b>');
  const view = viewState({state}, 'view');
  expect([...view.ids('open')]).toEqual([1, 4]);
  expect(view.names('names').size).toBe(0);
  expect(view.value('sort', isOneOf('asc', 'desc'), 'desc').get()).toBe('desc');
});
