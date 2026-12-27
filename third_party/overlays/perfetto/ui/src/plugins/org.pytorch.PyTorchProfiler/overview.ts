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
import {
  disclosureRow,
  disclosureToggle,
} from '../../core/embedder/agentprof_disclosure';
import {Duration} from '../../base/time';
import type {Trace} from '../../public/trace';
import {Button, ButtonVariant} from '../../widgets/button';
import {Card} from '../../widgets/card';
import {Icon} from '../../widgets/icon';
import {Tabs} from '../../widgets/tabs';
import {Menu, MenuItem} from '../../widgets/menu';
import {Popup, PopupPosition} from '../../widgets/popup';
import {isIPhone} from '../../core/embedder/agentprof_open_trace';
import {spanAcceleratorPresentation} from './accelerator_presentation';
import {isWorkloadOnlySpan, SpanViews} from './profile_views';
import {preloadRecordingWaterfall} from './waterfall';
import {
  formatTraceFileLabel,
  loadProfilerSpanData,
  loadTraceArchiveFiles,
  normalizeSpanName,
  prioritizeTraceFiles,
  type ProfilerSpan,
  type ProfilerSpanData,
  pendingSpanLoadSteps,
  type SpanLoadProgress,
} from './overview_data';
import {
  closeSecondaryPane,
  isLoadTimingsVisible,
  isOverviewCollapsed,
  isSplitSecondaryEnabled,
  isWideSplitViewport,
  navigate,
  overviewSubpage,
  saveLayout,
  setLoadTimingsLabel,
  setLoadTimingsVisible,
  setOverviewCollapsed,
  traceHost,
  traceHref,
} from './navigation';
import {isId, viewState} from '../../core/embedder/agentprof_view_state';
import {
  CustomTabView,
  getCustomTabStore,
  isCustomTabKey,
  setOverviewActiveContext,
} from './custom_tabs';
import {
  formatStepDurationMs,
  renderProfileLoadProgress,
  renderProfileLoadTimings,
  type ProfileLoadStep,
} from './profile_load_progress';
import './overview.scss';

interface OverviewAttrs {
  readonly trace: Trace;
  readonly spans?: ReadonlyArray<ProfilerSpan>;
  readonly error?: string;
  readonly subpage?: string;
  readonly embedded?: {
    tab: string;
    select: (tab: string) => void;
    steps: m.Children;
    summary: m.Children;
  };
}

const traceSpanCache = new WeakMap<Trace, Map<number, ProfilerSpanData>>();

function getTraceSpanCache(trace: Trace): Map<number, ProfilerSpanData> {
  let cache = traceSpanCache.get(trace);
  if (!cache) {
    cache = new Map<number, ProfilerSpanData>();
    traceSpanCache.set(trace, cache);
  }
  return cache;
}

const WATERFALL_STEP: ProfileLoadStep = {
  id: 'recording_waterfall',
  label: 'Recording waterfall',
  detail: 'Computing nested function depths and overlap with GPU kernels',
  status: 'pending',
};

/** The steps of preloadProfilerSpan(), before any of them has run. */
export function pendingProfilerSpanSteps(): ProfileLoadStep[] {
  return [...pendingSpanLoadSteps(), WATERFALL_STEP];
}

// The embedded agent UI warms the same cache used by the standalone view, and
// shows the same steps while it does.
export async function preloadProfilerSpan(
  trace: Trace,
  span: ProfilerSpan,
  onProgress?: (steps: ReadonlyArray<ProfileLoadStep>) => void,
): Promise<void> {
  let steps: ReadonlyArray<ProfileLoadStep> = pendingProfilerSpanSteps();
  const update = (next: ReadonlyArray<ProfileLoadStep>) => {
    steps = next;
    onProgress?.(steps);
  };
  const updateWaterfall = (state: Partial<ProfileLoadStep>) =>
    update([...steps.slice(0, -1), {...WATERFALL_STEP, ...state}]);
  try {
    const cache = getTraceSpanCache(trace);
    let data = cache.get(span.id);
    if (data) {
      update([...(data.loadTimings ?? []), WATERFALL_STEP]);
    } else {
      data = await loadProfilerSpanData(trace.engine, span, (progress) =>
        update([...progress.steps, WATERFALL_STEP]),
      );
      cache.set(span.id, data);
    }
    if (!data.functions.length) {
      updateWaterfall({status: 'skipped'});
      return;
    }
    const startedAtMs = performance.now();
    updateWaterfall({status: 'running', startedAtMs});
    await preloadRecordingWaterfall(traceHost(trace), span);
    updateWaterfall({
      status: 'done',
      durationMs: performance.now() - startedAtMs,
    });
  } catch (error) {
    // Don't leave a running step behind when a query fails.
    update(
      steps.map((step) =>
        step.status === 'running'
          ? {...step, status: 'failed'}
          : step.status === 'pending'
            ? {...step, status: 'skipped'}
            : step,
      ),
    );
    throw error;
  }
}

interface BaselineRunState {
  readonly trace: Trace;
  readonly spanId: number;
  readonly label: string;
  readonly data: ProfilerSpanData;
}

let activeBaselineRun: BaselineRunState | undefined;

export function clearBaselineRun(): void {
  activeBaselineRun = undefined;
}

// What the page shows, apart from its tab, which is in the route. The Inference
// tab of the Agent Profiler chooses its own profile.
function savedSelection(trace: Trace) {
  const state = viewState(traceHost(trace), 'pytorch.overview');
  return {
    span: state.optional('span', isId),
    baseline: state.optional('baseline', isId),
  };
}

function baselineLabel(
  trace: Trace,
  spans: ReadonlyArray<ProfilerSpan> | undefined,
  span: ProfilerSpan,
): string {
  const titlePrefix = trace.traceInfo.traceTitle
    ? `${trace.traceInfo.traceTitle} · `
    : '';
  const normalizedName = normalizeSpanName(span.name);
  return [
    `${titlePrefix}Profile ${(spans?.indexOf(span) ?? 0) + 1}`,
    normalizedName !== 'Profile' ? normalizedName : undefined,
    Duration.humanise(span.duration),
  ]
    .filter(Boolean)
    .join(' · ');
}

function spanPickerOption(span: ProfilerSpan, index: number) {
  const normalized = normalizeSpanName(span.name);
  const label = [
    `Profile ${index + 1}`,
    normalized !== 'Profile' ? normalized : undefined,
    span.workloadType,
  ]
    .filter(Boolean)
    .join(' · ');
  const details = [
    ...(span.members && span.members.length > 1
      ? [`${span.members.length} ranks`]
      : []),
    Duration.humanise(span.duration),
  ].join(' · ');
  const {hardwareText, icons} = spanAcceleratorPresentation(span);
  return {
    description: hardwareText
      ? `${label} · ${hardwareText} · ${details}`
      : `${label} · ${details}`,
    content: m(
      'span.pf-pytorch-overview__span-option',
      icons,
      m(
        'span.pf-pytorch-overview__span-option-text',
        label,
        hardwareText && [
          ' · ',
          m('span.pf-pytorch-overview__span-hardware', hardwareText),
        ],
        ` · ${details}`,
      ),
    ),
  };
}

export class PyTorchOverview implements m.ClassComponent<OverviewAttrs> {
  private trace?: Trace;
  private spanPickerOpen = false;
  private spanPickerTrigger?: HTMLButtonElement;
  private selectedSpanId?: number;
  private embedded = false;
  private data?: ProfilerSpanData;
  private error?: string;
  private requestId = 0;
  private views!: SpanViews;
  private bannerFilesExpanded = false;
  private archiveFiles: ReadonlyArray<string> = [];
  private loadProgress?: SpanLoadProgress;
  private spanDiscoveryStartedAtMs = performance.now();
  private progressTimer?: ReturnType<typeof setInterval>;

  private ensureProgressTimer(active: boolean): void {
    if (active) {
      if (this.progressTimer === undefined) {
        this.progressTimer = setInterval(() => {
          m.redraw();
        }, 100);
      }
    } else if (this.progressTimer !== undefined) {
      clearInterval(this.progressTimer);
      this.progressTimer = undefined;
    }
  }

  oninit({attrs}: m.CVnode<OverviewAttrs>) {
    this.updateSpans(attrs);
  }

  onbeforeupdate({attrs}: m.CVnode<OverviewAttrs>) {
    this.updateSpans(attrs);
  }

  onremove() {
    this.requestId++;
    this.ensureProgressTimer(false);
  }

  private updateSpans({trace, spans, embedded}: OverviewAttrs) {
    if (this.trace !== trace) {
      this.trace = trace;
      this.selectedSpanId = undefined;
      this.data = undefined;
      this.error = undefined;
      this.loadProgress = undefined;
      setLoadTimingsVisible(false);
      setLoadTimingsLabel(undefined);
      this.spanDiscoveryStartedAtMs = performance.now();
      this.views = new SpanViews(traceHost(trace));
      this.bannerFilesExpanded = false;
      this.archiveFiles = [];
      this.requestId++;
      if (!embedded) this.loadArchiveFiles(trace);
    }
    this.embedded = embedded !== undefined;
    const saved = embedded ? undefined : savedSelection(trace);
    const firstSpan =
      spans?.find((span) => span.id === saved?.span.get()) ?? spans?.[0];
    if (
      spans !== undefined &&
      firstSpan !== undefined &&
      !spans.some((span) => span.id === this.selectedSpanId)
    ) {
      void this.selectSpan(trace, firstSpan).then(() => {
        const baseline = spans.find((span) => span.id === saved?.baseline.get());
        if (baseline !== undefined) this.restoreBaseline(trace, spans, baseline);
      });
    }
  }

  // A saved baseline is another profile of this trace.
  private async restoreBaseline(
    trace: Trace,
    spans: ReadonlyArray<ProfilerSpan>,
    span: ProfilerSpan,
  ): Promise<void> {
    if (activeBaselineRun?.trace === trace) return;
    const cache = getTraceSpanCache(trace);
    try {
      const data =
        cache.get(span.id) ?? (await loadProfilerSpanData(trace.engine, span));
      if (this.trace !== trace) return;
      cache.set(span.id, data);
      const label = baselineLabel(trace, spans, span);
      activeBaselineRun = {trace, spanId: span.id, label, data};
      m.redraw();
    } catch {
      savedSelection(trace).baseline.set(undefined);
    }
  }

  private renderSpanPicker(
    trace: Trace,
    spans: ReadonlyArray<ProfilerSpan>,
    span: ProfilerSpan,
  ): m.Children {
    const selected = spanPickerOption(span, spans.indexOf(span));
    return m(
      '.pf-pytorch-overview__span-picker',
      m('label', {for: 'pytorch-profiler-span'}, 'Profile'),
      m(
        Popup,
        {
          className: 'pf-popup-menu pf-pytorch-span-menu',
          position: PopupPosition.Bottom,
          showArrow: false,
          onChange: (open) => {
            this.spanPickerOpen = open;
            if (!open) this.spanPickerTrigger?.focus();
          },
          trigger: m(MenuItem, {
            'id': 'pytorch-profiler-span',
            'className': 'pf-pytorch-overview__span-trigger',
            'label': selected.content,
            'title': selected.description,
            'aria-label': selected.description,
            'aria-expanded': String(this.spanPickerOpen),
            'aria-haspopup': 'menu',
            'rightIcon': 'expand_more',
            'closePopupOnClick': false,
            'oncreate': ({dom}) => {
              this.spanPickerTrigger = dom as HTMLButtonElement;
            },
            'onremove': () => {
              this.spanPickerOpen = false;
              this.spanPickerTrigger = undefined;
            },
            'onkeydown': (e: KeyboardEvent) => {
              if (!this.spanPickerOpen && e.key === 'ArrowDown') {
                e.preventDefault();
                this.spanPickerTrigger?.click();
              }
            },
          }),
        },
        this.spanPickerOpen &&
          m(
            Menu,
            {
              'role': 'menu',
              'aria-label': 'Profiles',
              'onkeydown': (e: KeyboardEvent) => {
                if (e.key === 'Tab') {
                  // Restore focus to the trigger before Tab moves naturally
                  // to the next or previous control outside the popup.
                  this.spanPickerTrigger?.click();
                  return;
                }
                const item = e.target as HTMLButtonElement;
                const menu = e.currentTarget as HTMLElement;
                let next: Element | null;
                switch (e.key) {
                  case 'Home':
                    next = menu.firstElementChild;
                    break;
                  case 'End':
                    next = menu.lastElementChild;
                    break;
                  case 'ArrowDown':
                    next = item.nextElementSibling ?? menu.firstElementChild;
                    break;
                  case 'ArrowUp':
                    next = item.previousElementSibling ?? menu.lastElementChild;
                    break;
                  default:
                    return;
                }
                if (next instanceof HTMLButtonElement) {
                  e.preventDefault();
                  next.focus();
                }
              },
            },
            spans.map((candidate, index) => {
              const option = spanPickerOption(candidate, index);
              const isCurrent = candidate.id === span.id;
              return m(MenuItem, {
                'key': candidate.id,
                'label': option.content,
                'title': option.description,
                'aria-label': option.description,
                'role': 'menuitemradio',
                'aria-checked': String(isCurrent),
                'tabindex': -1,
                'active': isCurrent,
                'rightIcon': isCurrent ? 'check' : undefined,
                'className': 'pf-pytorch-overview__span-item',
                'oncreate': ({dom}) => {
                  if (isCurrent) (dom as HTMLButtonElement).focus();
                },
                'onclick': () => {
                  if (!isCurrent) this.selectSpan(trace, candidate);
                },
              });
            }),
          ),
      ),
      m(
        'span',
        `${spans.length.toLocaleString()} captured profile${spans.length === 1 ? '' : 's'}`,
      ),
    );
  }

  private loadArchiveFiles(trace: Trace): void {
    const source = (
      trace.traceInfo as {
        source?: {type?: string; files?: ReadonlyArray<File>};
      }
    ).source;
    if (source?.type === 'ARRAY_BUFFER') return;
    const engine = trace.engine as {query?: unknown};
    if (typeof engine?.query !== 'function') return;
    void loadTraceArchiveFiles(trace.engine)
      .then((list) => {
        if (this.trace !== trace) return;
        if (list.length > 0) {
          this.archiveFiles = list;
          m.redraw();
        }
      })
      .catch(() => {});
  }

  private getBannerFiles(trace: Trace): ReadonlyArray<string> {
    const source = (
      trace.traceInfo as {
        source?: {type?: string; files?: ReadonlyArray<File>};
      }
    ).source;
    if (source?.type === 'MULTIPLE_FILES' && source.files) {
      const filtered = source.files.filter(
        (f) =>
          f.name !== 'merge_manifest.json' &&
          f.name !== 'perfetto_manifest.json',
      );
      const files = prioritizeTraceFiles(
        filtered,
        (f) => f.name,
        (f) => f.size,
      ).map((f) => formatTraceFileLabel(f.name, f.size));
      if (files.length > 0) return files;
    }
    if (this.archiveFiles.length > 1) {
      return this.archiveFiles;
    }
    if (trace.traceInfo.traceTitle) {
      return [trace.traceInfo.traceTitle];
    }
    return this.archiveFiles;
  }

  private renderBanner(trace: Trace): m.Children {
    const files = this.getBannerFiles(trace);
    if (files.length <= 1) {
      return m(
        '.pf-pytorch-overview__banner',
        m(Icon, {icon: 'description'}),
        m('span', files[0] ?? trace.traceInfo.traceTitle),
      );
    }
    const toggle = () => {
      this.bannerFilesExpanded = !this.bannerFilesExpanded;
    };
    return m(
      '.pf-pytorch-overview__banner.pf-pytorch-overview__banner--multi',
      m(
        '.pf-pytorch-overview__banner-row',
        disclosureRow(this.bannerFilesExpanded, toggle),
        disclosureToggle(
          this.bannerFilesExpanded,
          this.bannerFilesExpanded
            ? 'Collapse trace files list'
            : `Show all ${files.length} trace files`,
          toggle,
        ),
        m('span.pf-pytorch-overview__banner-primary', files[0]),
        m(
          'span.pf-pytorch-overview__banner-count',
          this.bannerFilesExpanded
            ? `${files.length} files`
            : `+${files.length - 1} more`,
        ),
      ),
      this.bannerFilesExpanded &&
        m(
          'ul.pf-pytorch-overview__banner-list',
          files
            .slice(1)
            .map((fileLabel, idx) =>
              m('li', {key: `${idx}:${fileLabel}`}, fileLabel),
            ),
        ),
    );
  }

  private async selectSpan(trace: Trace, span: ProfilerSpan): Promise<void> {
    if (this.selectedSpanId !== span.id) {
      this.views.reset();
    }
    const cache = getTraceSpanCache(trace);
    this.selectedSpanId = span.id;
    if (!this.embedded) savedSelection(trace).span.set(span.id);
    this.data = cache.get(span.id);
    this.error = undefined;
    this.loadProgress = undefined;
    const syncTimingsLabel = (loaded?: ProfilerSpanData) => {
      if (loaded?.loadTimings && loaded.loadTimings.length > 0) {
        setLoadTimingsLabel(
          loaded.totalLoadMs !== undefined
            ? `Query timings (${formatStepDurationMs(loaded.totalLoadMs)})`
            : 'Query timings',
        );
      } else {
        setLoadTimingsLabel(undefined);
      }
      trace.raf?.scheduleFullRedraw?.();
    };
    const request = ++this.requestId;
    if (this.data) {
      syncTimingsLabel(this.data);
      this.ensureProgressTimer(false);
      return;
    }
    syncTimingsLabel(undefined);
    this.ensureProgressTimer(true);
    try {
      const data = await loadProfilerSpanData(
        trace.engine,
        span,
        (progress) => {
          if (request !== this.requestId) return;
          this.loadProgress = progress;
          m.redraw();
        },
      );
      if (request !== this.requestId) return;
      cache.set(span.id, data);
      this.data = data;
      syncTimingsLabel(data);
    } catch (e) {
      if (request !== this.requestId) return;
      this.error = e instanceof Error ? e.message : String(e);
    } finally {
      if (request === this.requestId) {
        this.ensureProgressTimer(false);
      }
    }
    m.redraw();
  }

  view({
    attrs: {trace, spans, error, subpage, embedded},
  }: m.CVnode<OverviewAttrs>) {
    const data = this.data;
    const span = spans?.find(
      (candidate) => candidate.id === this.selectedSpanId,
    );
    const effectiveSubpage = embedded
      ? undefined
      : overviewSubpage(trace, subpage);
    if (!embedded) saveLayout(trace);
    const requested =
      embedded?.tab ??
      (effectiveSubpage === '/kernels'
        ? 'accelerator'
        : effectiveSubpage?.slice(1) || 'summary');
    const loadingSpan = span !== undefined && !data && !this.error;
    const hasTensorInputs = (data?.tensorInputs.length ?? 0) > 0;
    const tabs: Array<{
      readonly key: string;
      readonly title: string;
      readonly icon: string;
      readonly closable?: boolean;
      readonly onClose?: () => void;
    }> = [
      {
        key: 'summary',
        title: embedded ? 'Overview' : 'Summary',
        icon: 'dashboard',
      },
    ];
    if (embedded)
      tabs.push({key: 'steps', title: 'Steps', icon: 'format_list_numbered'});
    if (span || spans === undefined) {
      if (
        data?.workloadMetrics !== undefined ||
        (!data && requested === 'workload')
      ) {
        tabs.push({key: 'workload', title: 'Workload', icon: 'speed'});
      }
      if (
        (data?.ranksSummary?.length ?? 0) > 1 ||
        (!data && requested === 'ranks')
      ) {
        tabs.push({key: 'ranks', title: 'Ranks', icon: 'hub'});
      }
      if (
        (data?.functions.length ?? 0) > 0 ||
        (!data && requested === 'functions')
      ) {
        tabs.push({key: 'functions', title: 'Functions', icon: 'segment'});
      }
      if (
        embedded
          ? (data?.operators.length ?? 0) > 0 ||
            (!data && requested === 'operators')
          : !data || !isWorkloadOnlySpan(data) || requested === 'operators'
      ) {
        tabs.push({key: 'operators', title: 'Operators', icon: 'functions'});
      }
      if (hasTensorInputs || (!data && requested === 'tensors')) {
        tabs.push({key: 'tensors', title: 'Tensors', icon: 'view_array'});
      }
      if (
        !embedded &&
        ((data?.timing.markers.length ?? 0) > 0 ||
          (!data && requested === 'steps'))
      ) {
        tabs.push({key: 'steps', title: 'Steps', icon: 'format_list_numbered'});
      }
      if ((data?.memory.length ?? 0) > 0 || (!data && requested === 'memory')) {
        tabs.push({key: 'memory', title: 'Memory', icon: 'memory'});
      }
      if (
        (data?.deviceWork ?? 0) > 0 ||
        (!data && requested === 'accelerator')
      ) {
        tabs.push({
          key: 'accelerator',
          title: 'Accelerator',
          icon: 'developer_board',
        });
      }
    }
    if (embedded) {
      // Share the agent's header, profile selection, and timeline controls.
      // Use SGLang forward steps here, not PyTorch's ProfilerStep markers.
      const active = tabs.some((tab) => tab.key === requested)
        ? requested
        : 'summary';
      return m(
        '.pf-pytorch-overview.pf-pytorch-overview--embedded',
        m(Tabs, {
          className: 'ap-inference-tabs',
          activeTabKey: active,
          onTabChange: embedded.select,
          tabs: tabs.map((tab) => ({
            key: tab.key,
            title: tab.title,
            content:
              active === tab.key &&
              m(
                '.pf-pytorch-overview__content',
                active === 'steps'
                  ? embedded.steps
                  : this.renderTab(trace, active, embedded),
              ),
          })),
        }),
      );
    }
    const customTabStore = getCustomTabStore(trace);
    const customTabs = customTabStore.listTabs();
    for (const customTab of customTabs) {
      tabs.push({
        key: customTab.key,
        title: customTab.title,
        icon: customTab.icon,
        closable: true,
        onClose: () => {
          customTabStore.removeTab(customTab.id);
          if (active === customTab.key) {
            navigate(trace, '/pytorch/summary');
          }
        },
      });
    }
    const active = tabs.some((tab) => tab.key === requested)
      ? requested
      : 'summary';
    setOverviewActiveContext(trace, {
      spans,
      selectedSpan: span,
      baselineSpan: activeBaselineRun?.data.span,
      activeTabKey: active,
    });
    const currentRoutePage = trace.getCurrentRoute?.()?.page ?? '/pytorch';
    const splitEnabled = isSplitSecondaryEnabled(trace.settings);
    const isWideViewport = isWideSplitViewport();
    const splitTimelineOpen =
      splitEnabled && isWideViewport && currentRoutePage === '/viewer';
    if (isWideViewport && isOverviewCollapsed()) {
      const expandOverview = () => {
        setOverviewCollapsed(false);
        if (
          currentRoutePage === '' ||
          currentRoutePage === '/' ||
          currentRoutePage === '/pytorch'
        ) {
          closeSecondaryPane(trace);
        }
      };
      const recordingTitle =
        this.getBannerFiles(trace)[0] ??
        (trace.traceInfo.traceTitle || 'multiple traces');
      const iphoneStyle = isIPhone();
      return m(
        'aside.pf-pytorch-overview.pf-pytorch-overview--collapsed',
        {
          'className': iphoneStyle
            ? 'pf-pytorch-overview--collapsed-iphone'
            : undefined,
          'aria-label': `Collapsed overview (${recordingTitle})`,
          'onclick': expandOverview,
        },
        m(
          '.pf-pytorch-collapsed-bubble.pf-pytorch-collapsed-bubble--single',
          m(
            'button.pf-pytorch-collapsed-btn',
            {
              'type': 'button',
              'title': `Expand overview · ${recordingTitle}`,
              'aria-label': 'Expand overview',
              'onclick': (e: MouseEvent) => {
                e.stopPropagation();
                expandOverview();
              },
            },
            m(Icon, {icon: 'left_panel_open'}),
          ),
        ),
        tabs.length > 0 &&
          m(
            '.pf-pytorch-collapsed-bubble',
            {'role': 'toolbar', 'aria-label': 'Overview sections'},
            tabs.map((tab) =>
              m(
                'button.pf-pytorch-collapsed-btn',
                {
                  'type': 'button',
                  'title': tab.title,
                  'aria-label': tab.title,
                  'aria-pressed': String(active === tab.key),
                  'onclick': (e: MouseEvent) => {
                    e.stopPropagation();
                    setOverviewCollapsed(false);
                    navigate(trace, `/pytorch/${tab.key}`);
                  },
                },
                m(Icon, {icon: tab.icon, filled: active === tab.key}),
              ),
            ),
          ),
      );
    }
    return m(
      'main.pf-pytorch-overview',
      m(
        '.pf-pytorch-overview__inner',
        m(
          'header.pf-pytorch-overview__header',
          m(
            '.pf-pytorch-overview__toolbar',
            m(
              '.pf-pytorch-overview__selectors',
              span && spans && this.renderSpanPicker(trace, spans, span),
            ),
            m(
              '.pf-pytorch-overview__actions',
              trace.commands?.hasCommand?.(
                'dev.agentprof.Agentprof.OpenOverview',
              ) &&
                m(Button, {
                  'label': 'Agent turns',
                  'aria-label': 'Agent turns',
                  'icon': 'arrow_back',
                  'variant': ButtonVariant.Outlined,
                  'onclick': () =>
                    trace.navigate(traceHref(trace, '/agentprof/turns')),
                }),
              data &&
                span &&
                ((spans?.length ?? 0) > 1 || activeBaselineRun !== undefined) &&
                (() => {
                  const isCurrentBaseline =
                    activeBaselineRun?.trace === trace &&
                    activeBaselineRun.spanId === span.id;
                  return m(Button, {
                    label: isCurrentBaseline
                      ? 'Clear baseline'
                      : 'Set as baseline',
                    icon: 'compare_arrows',
                    active: isCurrentBaseline,
                    variant: ButtonVariant.Outlined,
                    onclick: () => {
                      if (isCurrentBaseline) {
                        activeBaselineRun = undefined;
                        savedSelection(trace).baseline.set(undefined);
                      } else {
                        savedSelection(trace).baseline.set(span.id);
                        activeBaselineRun = {
                          trace,
                          spanId: span.id,
                          label: baselineLabel(trace, spans, span),
                          data,
                        };
                      }
                    },
                  });
                })(),
              m(Button, {
                'label': splitTimelineOpen ? 'Close timeline' : 'Open timeline',
                'title': splitTimelineOpen ? 'Close timeline' : 'Open timeline',
                'aria-label': splitTimelineOpen
                  ? 'Close timeline'
                  : 'Open timeline',
                'icon': 'timeline',
                'variant': splitTimelineOpen
                  ? ButtonVariant.Outlined
                  : ButtonVariant.Filled,
                'onclick': () =>
                  splitTimelineOpen
                    ? closeSecondaryPane(trace)
                    : navigate(trace, '/viewer'),
              }),
              isWideViewport &&
                splitEnabled &&
                m(Button, {
                  'icon': 'left_panel_close',
                  'title': 'Collapse overview',
                  'aria-label': 'Collapse overview',
                  'variant': ButtonVariant.Minimal,
                  'onclick': () => {
                    setOverviewCollapsed(true);
                    if (currentRoutePage === '/pytorch') {
                      navigate(trace, '/viewer');
                    }
                  },
                }),
            ),
          ),
          (spans?.length ?? 0) > 1 &&
            !activeBaselineRun &&
            m(
              'p.pf-pytorch-overview__baseline-hint',
              'To compare profiles, select a profile, choose ',
              m('strong', 'Set as baseline'),
              ', then select another profile.',
            ),
          this.renderBanner(trace),
          trace.commands?.hasCommand?.(
            'dev.agentprof.Agentprof.OpenOverview',
          ) &&
            m(
              'p.pf-pytorch-workload__message',
              'Showing the full PyTorch profile. For individual model requests, open Agent turns.',
            ),
          isLoadTimingsVisible() &&
            data?.loadTimings &&
            renderProfileLoadTimings({
              steps: data.loadTimings,
              totalLoadMs: data.totalLoadMs,
              className: 'pf-pytorch-workload',
            }),
          activeBaselineRun &&
            m(
              '.pf-pytorch-baseline-banner.pf-pytorch-overview__baseline-banner',
              m('span.pf-pytorch-baseline-banner__swatch'),
              m(
                'span.pf-pytorch-baseline-banner__text',
                activeBaselineRun.trace === trace &&
                  activeBaselineRun.spanId === span?.id
                  ? 'Baseline run: '
                  : 'Comparing against baseline: ',
                spanAcceleratorPresentation(activeBaselineRun.data.span).icons,
                activeBaselineRun.label,
              ),
              m(Button, {
                label: 'Clear baseline',
                icon: 'close',
                compact: true,
                variant: ButtonVariant.Outlined,
                onclick: () => {
                  activeBaselineRun = undefined;
                  savedSelection(trace).baseline.set(undefined);
                },
              }),
            ),
        ),
        !error && loadingSpan
          ? m('.pf-pytorch-overview__content', this.renderSpanLoadProgress())
          : error
            ? m(
                'p.pf-pytorch-overview__content',
                {role: 'alert'},
                'Unable to discover profiles. ',
                error,
              )
            : spans === undefined
              ? this.renderSpanDiscoveryProgress()
              : !span && customTabs.length === 0
                ? m(
                    '.pf-pytorch-overview__content',
                    m(
                      Card,
                      {className: 'pf-pytorch-workload'},
                      m(
                        'header.pf-pytorch-overview__card-heading',
                        m('h2', 'No PyTorch workload or profile found'),
                        m(Button, {
                          label: 'Open timeline',
                          icon: 'timeline',
                          onclick: () => navigate(trace, '/viewer'),
                        }),
                      ),
                      m(
                        'p.pf-pytorch-workload__message',
                        'No PyTorch Workload or PyTorch Profiler profiles exist in this trace. Open the timeline to inspect the recorded tracks directly.',
                      ),
                    ),
                  )
                : m(Tabs, {
                    className: 'pf-pytorch-overview__tabs',
                    activeTabKey: active,
                    onTabChange: (key: string) =>
                      navigate(trace, '/pytorch/' + key),
                    tabs: tabs.map((tab) => ({
                      key: tab.key,
                      title: tab.title,
                      leftIcon: tab.icon,
                      closeButton: tab.closable,
                      onClose: tab.onClose,
                      content:
                        active === tab.key
                          ? m(
                              '.pf-pytorch-overview__content',
                              this.renderTab(trace, tab.key),
                            )
                          : undefined,
                    })),
                  }),
      ),
    );
  }

  private renderSpanDiscoveryProgress(): m.Children {
    return m('.pf-pytorch-overview__content', renderProfileLoadProgress({
      title: 'Loading profiles…',
      className: 'pf-pytorch-workload',
      elapsedMs: Math.max(0, performance.now() - this.spanDiscoveryStartedAtMs),
      active: {
        label: 'Discovering captured profiles and workloads',
        detail: 'Scanning PyTorch Profiler and Workload tracks and grouping multi-rank profiles',
      },
    }));
  }

  private renderSpanLoadProgress(): m.Children {
    const prog = this.loadProgress;
    return renderProfileLoadProgress({
      title: 'Loading profile…',
      className: 'pf-pytorch-workload',
      elapsedMs: prog && Math.max(prog.elapsedMs, performance.now() - prog.startedAtMs),
      active: prog && {label: prog.currentStepLabel, detail: prog.currentStepDetail},
      steps: prog?.steps,
      position: prog && {
        current: Math.min(prog.totalSteps, prog.currentStepIndex + 1),
        completed: prog.completedSteps,
        total: prog.totalSteps,
      },
    });
  }

  private renderTab(
    trace: Trace,
    tab: string,
    embedded?: OverviewAttrs['embedded'],
  ): m.Children {
    const select =
      embedded?.select ?? ((key: string) => navigate(trace, '/pytorch/' + key));
    if (isCustomTabKey(tab)) {
      const customTab = getCustomTabStore(trace).getTabByKey(tab);
      if (customTab) {
        return m(CustomTabView, {
          trace,
          tab: customTab,
          onTabEmpty: () => {
            navigate(trace, '/pytorch/summary');
          },
        });
      }
    }
    const data = this.data;
    if (this.error) {
      return m(
        'p.pf-pytorch-workload__message',
        {role: 'alert'},
        'Unable to load selected profile. ',
        this.error,
      );
    }
    if (!data) {
      if (this.selectedSpanId === undefined) {
        return m(
          Card,
          {className: 'pf-pytorch-workload'},
          m(
            'header.pf-pytorch-overview__card-heading',
            m('h2', 'No PyTorch workload or profile found'),
            m(Button, {
              label: 'Open timeline',
              icon: 'timeline',
              onclick: () => navigate(trace, '/viewer'),
            }),
          ),
          m(
            'p.pf-pytorch-workload__message',
            'No PyTorch Workload or PyTorch Profiler profiles exist in this trace. Open the timeline to inspect the recorded tracks directly.',
          ),
        );
      }
      return this.renderSpanLoadProgress();
    }
    const baseline =
      activeBaselineRun && activeBaselineRun.data !== data
        ? activeBaselineRun.data
        : undefined;
    const views = this.views.show({
      data,
      baseline,
      openTab: select,
      embedded: embedded !== undefined,
    });
    switch (tab) {
      case 'steps':
        return views.steps();
      case 'workload':
        return views.workload();
      case 'ranks':
        return views.ranks();
      case 'functions':
        return views.functions();
      case 'operators':
        return views.operators();
      case 'tensors':
        return views.tensors();
      case 'memory':
        return views.memory();
      case 'accelerator':
        return views.accelerators();
      default:
        return [
          views.summaryCard(),
          views.ranksSummaryCard(),
          views.acceleratorsSummaryCard(),
          embedded?.summary,
          views.topFunctionsCard(),
          views.topOperatorsCard(),
        ];
    }
  }
}
