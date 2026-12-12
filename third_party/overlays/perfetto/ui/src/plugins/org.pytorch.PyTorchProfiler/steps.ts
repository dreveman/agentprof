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
import {Duration, type duration} from '../../base/time';
import type {Trace} from '../../public/trace';
import {Button} from '../../widgets/button';
import {Card} from '../../widgets/card';
import {Icon} from '../../widgets/icon';
import {navigate} from './navigation';
import type {StepInterval, ProfilerSpanData} from './overview_data';

export class StepsCard implements m.ClassComponent<{
  trace: Trace;
  data: ProfilerSpanData;
}> {
  view({
    attrs: {trace, data},
  }: m.CVnode<{trace: Trace; data: ProfilerSpanData}>) {
    return m(
      Card,
      {className: 'pf-pytorch-workload'},
      m(
        'header.pf-pytorch-workload__header',
        m(
          '.pf-pytorch-workload__heading',
          m(Icon, {icon: 'timer'}),
          m('h2', 'Step cadence'),
        ),
        m(
          'p',
          'Consecutive profiler step boundaries within the selected profile.',
        ),
      ),
      this.renderSummary(trace, data),
    );
  }

  private renderSummary(trace: Trace, data: ProfilerSpanData): m.Children {
    const {timing} = data;
    const max = timing.max;
    return [
      max === undefined
        ? m(
            'p.pf-pytorch-workload__message',
            timing.markers.length === 0
              ? 'No ProfilerStep markers recorded. Step cadence is unavailable for this trace.'
              : 'At least two consecutive ProfilerStep markers are needed to measure cadence.',
          )
        : [
            m(
              'dl.pf-pytorch-workload__metrics',
              metric(
                'Measured intervals',
                timing.intervals.length.toLocaleString(),
              ),
              metric('Mean cadence', formatTiming(timing.mean)),
              metric('Median (P50)', formatTiming(timing.p50 ?? timing.mean)),
              metric('P90 cadence', formatTiming(timing.p90 ?? timing.mean)),
              metric('P95 cadence', formatTiming(timing.p95 ?? timing.max)),
              metric('P99 cadence', formatTiming(timing.p99 ?? timing.max)),
              metric('Fastest cadence', formatTiming(timing.min)),
              metric('Slowest cadence', formatTiming(timing.max)),
            ),
            m(
              'section.pf-pytorch-workload__intervals',
              {'aria-label': 'Step intervals'},
              timing.intervals.map((interval) =>
                this.renderInterval(trace, interval, max),
              ),
            ),
          ],
      m(
        'p.pf-pytorch-workload__scope',
        timing.markers.length.toLocaleString(),
        ' recorded step markers. ',
        data.laneCount > 1
          ? 'Showing the CPU lane with the most markers. '
          : '',
        'Intervals use consecutive CPU marker starts, not accelerator completion time. ',
        'The final marker has no following boundary.',
      ),
    ];
  }

  private renderInterval(
    trace: Trace,
    interval: StepInterval,
    max: duration,
  ): m.Children {
    const label = 'Step ' + interval.marker.stepNumber;
    return m(
      '.pf-pytorch-workload__interval',
      {key: interval.marker.id},
      m(Button, {
        label,
        title: 'Show ' + label.toLowerCase() + ' interval in the timeline',
        className: 'pf-pytorch-workload__step',
        onclick: () => {
          trace.timeline.panSpanIntoView(interval.marker.ts, interval.end, {
            align: 'zoom',
            margin: 0.1,
          });
          navigate(trace, '/viewer');
        },
      }),
      m(
        '.pf-pytorch-workload__bar-track',
        {'aria-hidden': 'true'},
        m('.pf-pytorch-workload__bar', {
          style: {width: (Number(interval.duration) / Number(max)) * 100 + '%'},
        }),
      ),
      m('span.pf-pytorch-workload__duration', formatTiming(interval.duration)),
    );
  }
}

function metric(label: string, value: string): m.Children {
  return m('div', m('dt', label), m('dd', value));
}

function formatTiming(value: duration | undefined): string {
  return value === undefined ? 'Not recorded' : Duration.humanise(value);
}
