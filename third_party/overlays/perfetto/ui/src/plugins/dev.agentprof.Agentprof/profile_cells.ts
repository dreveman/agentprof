// SPDX-License-Identifier: Apache-2.0
// Small pieces shared by the profile views: bars, deltas, names and icons.
import m from 'mithril';
import {eventLinkIcon, eventLinkTitle, type ViewHost} from '../../core/embedder/agentprof_view_host';
import type {SqlValue} from '../../trace_processor/query_result';
import {Button, ButtonVariant} from '../../widgets/button';
import {Callout} from '../../widgets/callout';
import {Card} from '../../widgets/card';
import {Intent} from '../../widgets/common';
import type {DeltaInfo} from './baseline';
import {harnessIcon} from './harness_icon';
import {modelDisplayName} from './model_display';
import {duration, number, numericOrUndefined, sessionExcerpt, value, type Row} from './profile_format';
import {modelCallDescription, toolDescription, toolOutputSummary} from './tool_description';

export function metric(label: string, v: string, detail?: m.Children): m.Children {
  return m(Card, {className: 'ap-metric'}, m('.ap-label', label), m('strong', v), detail);
}

export function headlineMetric(label: string, v: string, explanation: string, detail?: m.Children): m.Children {
  return m(Card, {className: 'ap-headline-metric', title: explanation},
    m('.ap-headline-label', label), m('strong', v), detail);
}

export function answer(text: string): m.Children {return m(Callout, {icon: 'lightbulb', intent: Intent.Primary}, text);}

export function shareBar(
  fraction: SqlValue | undefined,
  title?: string,
  stacked = false,
  baselineFraction?: number,
): m.Children {
  if (fraction === null || fraction === undefined) return 'Not recorded';
  const share = Number(fraction);
  const clamped = Math.min(100, Math.max(0, share * 100));
  const hasBase = baselineFraction !== undefined && Number.isFinite(baselineFraction);
  const clampedBase = hasBase ? Math.min(100, Math.max(0, baselineFraction * 100)) : undefined;
  const percentage = m('span.ap-cellbar__pct', `${(share * 100).toFixed(1)}%`);
  const curTrack = m('.ap-cellbar__track', m('.ap-cellbar__fill', {
    style: `width:${clamped.toFixed(1)}%`,
  }));
  const baseTrack = clampedBase !== undefined
    ? m('.ap-cellbar__track', m('.ap-cellbar__fill.ap-cellbar__fill--baseline', {
      style: `width:${clampedBase.toFixed(1)}%`,
    }))
    : undefined;
  const fullTitle = hasBase
    ? [title, `Baseline: ${(baselineFraction * 100).toFixed(1)}%`].filter(Boolean).join(' · ')
    : title;
  const ariaLabel = hasBase
    ? `${(share * 100).toFixed(1)}% (baseline ${(baselineFraction * 100).toFixed(1)}%)`
    : `${(share * 100).toFixed(1)}%`;
  const tracks = baseTrack !== undefined
    ? (stacked ? [curTrack, baseTrack] : m('.ap-cellbar__tracks', curTrack, baseTrack))
    : curTrack;
  return m(stacked ? '.ap-cellbar.ap-cellbar--stacked' : '.ap-cellbar',
    {title: fullTitle, role: 'img', 'aria-label': ariaLabel},
    stacked ? [percentage, tracks] : [tracks, percentage]);
}

export function parallelBarPair(
  current: number,
  baseline: number,
  maxValue?: number,
  title?: string,
  label?: string,
): m.Children {
  if (!Number.isFinite(current) || !Number.isFinite(baseline)) return undefined;
  const scale = Math.max(maxValue ?? 0, current, baseline);
  if (!(scale > 0)) return undefined;
  const curPct = Math.min(100, Math.max(0, current / scale * 100));
  const basePct = Math.min(100, Math.max(0, baseline / scale * 100));
  return m('.ap-cellbar.ap-cellbar--stacked.ap-compare-bars', {
    title,
    role: 'img',
    'aria-label': title ?? `${curPct.toFixed(0)}% vs baseline ${basePct.toFixed(0)}%`,
  },
    label !== undefined && m('span.ap-cellbar__pct', label),
    m('.ap-cellbar__track', m('.ap-cellbar__fill', {style: `width:${curPct.toFixed(1)}%`})),
    m('.ap-cellbar__track', m('.ap-cellbar__fill.ap-cellbar__fill--baseline', {style: `width:${basePct.toFixed(1)}%`})),
  );
}

export function renderDelta(
  info: DeltaInfo | undefined,
  baselineTitle?: string,
  suffix = ' vs base',
): m.Children {
  if (info === undefined) return undefined;
  const toneClass =
    info.tone === 'better' ? 'ap-delta--better' :
    info.tone === 'worse' ? 'ap-delta--worse' : undefined;
  return m('span.ap-delta', {
    className: toneClass,
    title: baselineTitle,
    'aria-label': `difference versus baseline: ${info.text}`,
  }, `${info.text}${suffix}`);
}

export function rateMarker(rate: SqlValue | undefined, fastest: number | undefined): m.Children {
  if (rate === null || rate === undefined) return 'Not recorded';
  const value = Number(rate);
  const label = value.toLocaleString('en-US', {maximumFractionDigits: 1});
  if (fastest === undefined || !Number.isFinite(value)) return label;
  const position = Math.min(100, Math.max(0, value / fastest * 100));
  return m('.ap-rate', {
    role: 'img',
    'aria-label': `${label} output tokens per second; fastest measured session: ${fastest.toLocaleString('en-US', {maximumFractionDigits: 1})}`,
    title: `${label} output tokens/s · shared scale: 0 to ${fastest.toLocaleString('en-US', {maximumFractionDigits: 1})}`,
  },
    m('span.ap-rate__value', label),
    m('.ap-rate__axis', m('span.ap-rate__dot', {style: {left: `${position.toFixed(1)}%`}})));
}

export function recordedWindow(windowMs: SqlValue | undefined, fractions: (number | null)[] | undefined,
                        clockAligned: boolean): m.Children {
  if (windowMs === null || windowMs === undefined) return 'Not recorded';
  return m('.ap-window-cell', m('span', duration(windowMs)),
    !clockAligned ? m('span.ap-muted', 'Unavailable') :
      !fractions?.some(f => f !== null) ? m('span.ap-muted', 'Not recorded') :
        m('.ap-spark', {role: 'img', 'aria-label': 'Measured model and tool activity across 48 equal time buckets'},
          fractions.map(f => m('.ap-spark__bar', {
            style: {height: `${Math.max(3, Math.min(1, Math.max(0, f ?? 0)) * 100)}%`},
          }))));
}

export function systemCoverageBadges(sys: Row): m.Children {
  const pills: [string, boolean][] = [
    ['Kernel sched', number(sys.has_sched) > 0 || number(sys.has_thread_state) > 0],
    ['Process stats', number(sys.has_process_stats) > 0],
    ['Host stats', number(sys.has_sys_stats) > 0],
    ['CPU stacks', number(sys.has_perf_samples) > 0],
  ];
  return m('.ap-system-badges',
    pills.map(([label, present]) =>
      m('span.ap-system-badge', {className: present ? 'ap-system-badge--on' : 'ap-system-badge--off'}, label)));
}

export function harnessIcons(v: SqlValue | undefined): m.Children {
  return m('.ap-harness-icons', value(v).split(',').map(harness => harnessIcon(harness)));
}

export function modelIdentity(row: Row): m.Children {
  // Keep provider/model pairs intact when a capture includes different agents
  // or changes configuration. Separate concatenated lists lose that association.
  const identities: {provider: SqlValue; model: SqlValue}[] = typeof row.model_identities === 'string'
    ? JSON.parse(row.model_identities) : [{provider: row.provider ?? null, model: row.model ?? null}];
  return m('.ap-model-identities', identities.map(identity => {
    const model = value(identity.model);
    const provider = value(identity.provider);
    // Keep the exact model ID for grouping and inspection; omit Claude's
    // dated snapshot suffix from the visible label.
    const label = modelDisplayName(model);
    return m('.ap-model-identity', {title: `${provider} / ${model}`},
      m('span.ap-model-name', label),
      provider !== 'Not recorded' && m('span.ap-model-provider', provider));
  }));
}

export function sessionLabels(row: Row): string[] {
  return typeof row.session_labels === 'string' ? JSON.parse(row.session_labels) : [];
}

export function profileDisplayLabel(row: Row): string {
  const capture = typeof row.capture === 'string' ? row.capture.trim() : '';
  const recordedId = typeof row.recorded_id === 'string' ? row.recorded_id : '';
  if (capture && capture !== 'Legacy capture' && (!recordedId || !recordedId.startsWith(capture))) {
    return capture;
  }
  return sessionExcerpt(row.prompt_text, row.session);
}

export function sessionName(row: Row, host: ViewHost, inDisclosure = false): m.Children {
  const name = sessionExcerpt(row.prompt_text, row.session);
  const labels = sessionLabels(row);
  const subtitle = labels.length > 0 && m('span.ap-session-labels',
    labels.map(label => m('span.ap-session-label', label)));
  if (row.prompt_id === null || row.prompt_id === undefined) {
    return m('.ap-session-name', m('span.ap-prompt-fallback', name), subtitle);
  }
  const timelineLink = m(Button, {
    ...(inDisclosure ? {icon: eventLinkIcon(host)} : {label: name, rightIcon: eventLinkIcon(host), shrink: true}),
    compact: true,
    variant: ButtonVariant.Minimal, className: 'ap-prompt-link',
    title: host.live ? `Session ${value(row.session)} · Open the full recorded prompt in the timeline`
      : eventLinkTitle(host, 'this prompt'),
    'aria-label': host.live ? `Open prompt: ${name}` : eventLinkTitle(host, 'this prompt'),
    onclick: (event: MouseEvent) => {
      event.stopPropagation();
      host.open({id: number(row.prompt_id)});
    },
  });
  return m('.ap-session-name', inDisclosure
    ? m('.ap-disclosure-label', m('span.ap-prompt-fallback', name), timelineLink)
    : timelineLink, subtitle);
}

/** `missing` says why there is no text: not recorded, or left out of a report. */
export function invocationDescription(row: Row, missing = 'Not recorded'): m.Children {
  const intent = typeof row.intent === 'string' ? row.intent : undefined;
  if (row.kind === 'model-call') {
    const description = modelCallDescription({
      provider: typeof row.provider === 'string' ? row.provider : null,
      model: typeof row.model === 'string' ? row.model : null,
      model_kind: typeof row.model_kind === 'string' ? row.model_kind : null,
      question_ids: typeof row.question_ids === 'string' ? row.question_ids : null,
      classifier_answers: typeof row.classifier_answers === 'string' ? row.classifier_answers : null,
      stop_reason: typeof row.stop_reason === 'string' ? row.stop_reason : null,
      total_tokens: typeof row.total_tokens === 'number' ? row.total_tokens : null,
      cost_usd: typeof row.cost_usd === 'number' ? row.cost_usd : null,
      start_not_recorded: typeof row.start_not_recorded === 'number' ? row.start_not_recorded : null,
    });
    return description === undefined ? m('span.ap-description-missing', missing) : description;
  }
  const isScript = row.kind === 'script';
  const description = toolDescription(intent, typeof row.arguments === 'string' ? row.arguments : undefined,
    isScript ? {
      language: typeof row.language === 'string' ? row.language : undefined,
      lineCount: row.line_count === null || row.line_count === undefined ? undefined : Number(row.line_count),
      truncated: number(row.args_truncated) !== 0,
    } : undefined);
  if (description === undefined) return m('span.ap-description-missing', missing);
  const partial = !intent?.trim() && !isScript && number(row.args_truncated) !== 0;
  return m('.ap-tool-description', {
    className: intent?.trim() || isScript ? undefined : 'ap-tool-description--arguments',
    title: description + (partial ? '\n(Some arguments were omitted from the recording.)' : ''),
  }, description);
}

export function toolOutput(row: Row): m.Children {
  const truncated = number(row.output_truncated) !== 0;
  const summary = toolOutputSummary(row.output, truncated);
  if (summary === undefined) return m('span.ap-description-missing', 'Not recorded');
  return [m('.ap-tool-description.ap-tool-description--arguments', {title: summary.title}, summary.text),
    truncated && m('span.ap-tool-output-cut', 'Truncated')];
}

export function sessionFact(label: string, contents: m.Children, title?: string): m.Children {
  return m('.ap-session-fact', {title}, m('.ap-label', label), m('.ap-session-fact__value', contents));
}

export function activitySeries(rows: Row[]): Map<number, (number | null)[]> {
  const byCapture = new Map<number, (number | null)[]>();
  for (const point of rows) {
    const id = number(point.capture_id);
    let series = byCapture.get(id);
    if (series === undefined) {
      series = new Array<number | null>(48).fill(null);
      byCapture.set(id, series);
    }
    series[number(point.bin)] = point.busy_fraction === null ? null : number(point.busy_fraction);
  }
  return byCapture;
}

export function baselineBusyShare(row?: Row): number | undefined {
  if (!row) return undefined;
  const busy = numericOrUndefined(row.model_busy_ms);
  const dur = numericOrUndefined(row.duration_ms);
  if (busy === undefined || dur === undefined || !(dur > 0)) return undefined;
  return busy / dur;
}

export function baselineContextShare(row: Row, baselineRow?: Row): number | undefined {
  if (!baselineRow) return undefined;
  const share = numericOrUndefined(baselineRow.context_share);
  if (share === undefined) return undefined;
  const curWindow = number(row.context_window_tokens);
  const baseWindow = number(baselineRow.context_window_tokens);
  if (!(curWindow > 0) || curWindow !== baseWindow) return undefined;
  return share;
}
