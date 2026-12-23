// SPDX-License-Identifier: Apache-2.0

import m from 'mithril';
import {Card} from '../../widgets/card';
import {Icon} from '../../widgets/icon';
import './profile_load_progress.scss';

export interface ProfileLoadStep {
  readonly id: string;
  readonly label: string;
  readonly detail: string;
  readonly status: 'pending' | 'running' | 'done' | 'skipped' | 'failed';
  readonly durationMs?: number;
  readonly startedAtMs?: number;
  readonly rows?: number;
  readonly substeps?: ReadonlyArray<ProfileLoadStep>;
}

export function formatStepDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0 ms';
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
  if (ms >= 10) return `${Math.round(ms)} ms`;
  return `${ms.toFixed(1)} ms`;
}

interface ProgressAttrs {
  readonly title: string;
  readonly className?: string;
  readonly elapsedMs?: number;
  readonly active?: Pick<ProfileLoadStep, 'label' | 'detail'>;
  readonly steps?: ReadonlyArray<ProfileLoadStep>;
  readonly position?: {
    readonly current: number;
    readonly completed: number;
    readonly total: number;
  };
  readonly showPercent?: boolean;
}

export function renderProfileLoadProgress(attrs: ProgressAttrs): m.Children {
  const {
    title,
    className = '',
    elapsedMs,
    active,
    steps,
    position,
    showPercent,
  } = attrs;
  const bounded = position !== undefined && position.total > 0;
  const pct = bounded
    ? Math.round((100 * position.completed) / position.total)
    : 0;
  const stepLabel = bounded
    ? `Step ${position.current} of ${position.total}`
    : undefined;
  const badge = [
    stepLabel,
    bounded && showPercent ? `${pct}%` : undefined,
    elapsedMs === undefined
      ? undefined
      : `${bounded ? '' : 'Elapsed '}${formatStepDurationMs(elapsedMs)}`,
  ]
    .filter(Boolean)
    .join(' · ');
  return m(
    Card,
    {
      'className': `pf-pytorch-loading ${className}`,
      'role': 'status',
      'aria-atomic': 'false',
    },
    m(
      '.pf-pytorch-loading__header',
      m('h2', title),
      badge && m('span.pf-pytorch-loading__badge', {'aria-live': 'off'}, badge),
    ),
    m(
      '.pf-pytorch-loading__bar',
      {
        'className': bounded ? '' : 'pf-pytorch-loading__bar--indeterminate',
        'role': 'progressbar',
        'aria-label': title,
        'aria-valuemax': bounded ? position.total : undefined,
        'aria-valuenow': bounded ? position.completed : undefined,
        'aria-valuetext': stepLabel,
      },
      m('.pf-pytorch-loading__fill', {
        style: bounded ? {width: `${pct}%`} : undefined,
      }),
    ),
    active &&
      m(
        '.pf-pytorch-loading__active',
        m('span.pf-pytorch-loading__pulse', {'aria-hidden': 'true'}),
        m(
          '.pf-pytorch-loading__active-text',
          m('strong', active.label),
          m('span', active.detail),
        ),
      ),
    steps && renderStepTimingList(steps, performance.now(), false),
  );
}

interface TimingsAttrs {
  readonly steps: ReadonlyArray<ProfileLoadStep>;
  readonly totalLoadMs?: number;
  readonly className?: string;
}

export function renderProfileLoadTimings(attrs: TimingsAttrs): m.Children {
  const {steps, totalLoadMs, className = ''} = attrs;
  return m(
    Card,
    {className: `pf-pytorch-loading pf-pytorch-loading--timings ${className}`},
    m(
      '.pf-pytorch-loading__header',
      m('h2', 'Profile query timings'),
      totalLoadMs !== undefined &&
        m(
          'span.pf-pytorch-loading__badge',
          `Total ${formatStepDurationMs(totalLoadMs)} across ${steps.length} ${steps.length === 1 ? 'step' : 'steps'}`,
        ),
    ),
    renderStepTimingList(steps, performance.now(), true),
  );
}

function renderStepTimingList(
  steps: ReadonlyArray<ProfileLoadStep>,
  now: number,
  showDetails: boolean,
): m.Children {
  return m(
    'ol.pf-pytorch-loading__steps',
    {'aria-live': 'off'},
    steps.map((step, idx) => {
      const timing =
        step.durationMs === undefined
          ? undefined
          : formatStepDurationMs(step.durationMs);
      const rightText =
        step.status === 'done'
          ? [
              step.rows === undefined
                ? undefined
                : `${step.rows.toLocaleString()} ${step.rows === 1 ? 'row' : 'rows'}`,
              timing,
            ]
              .filter(Boolean)
              .join(' · ')
          : step.status === 'running' && step.startedAtMs !== undefined
            ? `${formatStepDurationMs(Math.max(0, now - step.startedAtMs))}…`
            : step.status;
      const icon =
        step.status === 'done'
          ? 'check_circle'
          : step.status === 'failed'
            ? 'error_outline'
            : step.status === 'skipped'
              ? 'remove_circle_outline'
              : 'radio_button_unchecked';
      return m(
        'li.pf-pytorch-loading__entry',
        {key: step.id},
        m(
          '.pf-pytorch-loading__step',
          {className: `pf-pytorch-loading__step--${step.status}`},
          step.status === 'running'
            ? m('span.pf-pytorch-loading__pulse', {'aria-hidden': 'true'})
            : m(Icon, {icon}),
          m(
            '.pf-pytorch-loading__step-body',
            m(
              'span.pf-pytorch-loading__step-title',
              `${idx + 1}. ${step.label}`,
            ),
            m('span.pf-pytorch-loading__step-detail', step.detail),
          ),
          m('span.pf-pytorch-loading__step-time', rightText),
        ),
        showDetails && step.substeps?.length
          ? m(
              'details.pf-pytorch-loading__substeps',
              m('summary', 'Query details'),
              renderStepTimingList(step.substeps, now, true),
            )
          : undefined,
      );
    }),
  );
}
