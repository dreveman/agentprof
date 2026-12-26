// SPDX-License-Identifier: Apache-2.0
import {expect, test} from 'vitest';
import {Time} from '../../base/time';
import type {Trace} from '../../public/trace';
import {createTraceHosts, eventLinkIcon, eventLinkTitle} from './agentprof_view_host';
import {liveHost, reportHost} from './agentprof_view_testing';

const order = (mock: {mock: {invocationCallOrder: number[]}}) => mock.mock.invocationCallOrder[0]!;

test('opening an event zooms to it, shows the timeline, then selects it', () => {
  const {host, trace, navigate} = liveHost();
  host.open({id: 7, start: Time.fromRaw(10n), end: Time.fromRaw(20n), margin: 0.5});
  expect(trace.timeline.panSpanIntoView).toHaveBeenCalledWith(10n, 20n, {align: 'zoom', margin: 0.5});
  expect(navigate).toHaveBeenCalledWith(expect.anything(), '/viewer');
  expect(trace.selection.selectSqlEvent).toHaveBeenCalledWith('slice', 7, {scrollToSelection: true});
  expect(order(trace.timeline.panSpanIntoView)).toBeLessThan(order(navigate));
  expect(order(navigate)).toBeLessThan(order(trace.selection.selectSqlEvent));
});

test('an event without a time range is only selected, and a range only shown', () => {
  const event = liveHost();
  event.host.open({table: 'counter', id: 3});
  expect(event.trace.timeline.panSpanIntoView).not.toHaveBeenCalled();
  expect(event.trace.selection.selectSqlEvent).toHaveBeenCalledWith('counter', 3, expect.anything());

  const range = liveHost();
  range.host.open({start: Time.fromRaw(1n), end: Time.fromRaw(2n)});
  expect(range.trace.timeline.panSpanIntoView).toHaveBeenCalledWith(1n, 2n, {align: 'zoom', margin: 0.1});
  expect(range.trace.selection.selectSqlEvent).not.toHaveBeenCalled();
});

test('a trace keeps its host, so views can cache results by host', () => {
  const host = createTraceHosts(() => {});
  const [a, b] = [{}, {}] as unknown as [Trace, Trace];
  expect(host(a)).toBe(host(a));
  expect(host(a)).not.toBe(host(b));
});

test('links say what they do', () => {
  expect(eventLinkTitle(liveHost().host, 'kernel')).toBe('Open kernel in timeline');
  expect(eventLinkTitle(reportHost(), 'kernel')).toBe('Copy the event ID of kernel');
  expect(eventLinkIcon(liveHost().host)).not.toBe(eventLinkIcon(reportHost()));
});
