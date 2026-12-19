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
import {Duration} from '../../base/time';
import type {Trace} from '../../public/trace';
import {Button, ButtonVariant} from '../../widgets/button';
import {Card} from '../../widgets/card';
import {Icon} from '../../widgets/icon';
import {Tabs} from '../../widgets/tabs';
import {Menu, MenuItem} from '../../widgets/menu';
import {Popup, PopupPosition} from '../../widgets/popup';
import {isIPhone} from '../../core/embedder/agentprof_open_trace';
import {
  acceleratorPresentation,
  detectAcceleratorVendor,
  renderAcceleratorVendorIcon,
  type AcceleratorVendorInfo,
} from './accelerator_presentation';
import {CudaGraphSection} from './cuda_graphs';
import {FunctionList} from './functions';
import {KernelTable} from './kernels';
import {OperatorTable} from './operators';
import {MemoryTable} from './memory';
import {RankSummaryTable} from './ranks';
import {TensorInputTable} from './tensors';
import {StepsCard} from './steps';
import {RecordingWaterfall} from './waterfall';
import {
  buildWorkloadHighlightItems,
  classifyMetricDelta,
  formatWorkloadEngine,
  renderMetricDelta,
  type MetricDelta,
  type MetricDeltaTone,
  type MetricPolarity,
  WorkloadCard,
} from './workload';
import {
  formatTraceFileLabel,
  loadProfilerSpanData,
  loadTraceArchiveFiles,
  normalizeSpanName,
  prioritizeTraceFiles,
  type AcceleratorDevice,
  type KernelSummary,
  type ProfilerSpan,
  type ProfilerSpanData,
  type RankSummary,
  type SpanLoadProgress,
  type SpanLoadStepTiming,
} from './overview_data';
import {
  closeSecondaryPane,
  isLoadTimingsVisible,
  isOverviewCollapsed,
  isSplitSecondaryEnabled,
  isWideSplitViewport,
  navigate,
  overviewSubpage,
  setLoadTimingsLabel,
  setLoadTimingsVisible,
  setOverviewCollapsed,
  traceHref,
} from './navigation';
import {
  CustomTabView,
  getCustomTabStore,
  isCustomTabKey,
  setOverviewActiveContext,
} from './custom_tabs';
import './overview.scss';

export function uniqueAccelerators(data: ProfilerSpanData): ReadonlyArray<{
  readonly label: string;
  readonly apiLabel?: string;
  readonly count: number;
  readonly vendor: AcceleratorVendorInfo;
}> {
  const apiText =
    data.acceleratorApis.length > 0
      ? data.acceleratorApis.join(', ')
      : undefined;
  const groups = new Map<
    string,
    {
      label: string;
      apiLabel?: string;
      count: number;
      vendor: AcceleratorVendorInfo;
    }
  >();
  for (const dev of data.acceleratorDevices) {
    const rawLabel = (dev.name ?? dev.vendor ?? 'Unnamed accelerator')
      .trim()
      .replace(/\s+#\d+$/, '');
    const vendor = detectAcceleratorVendor(
      `${dev.vendor ?? ''} ${dev.name ?? ''}`,
      data.acceleratorApis,
    );
    const existing = groups.get(rawLabel);
    if (existing) {
      existing.count += 1;
    } else {
      groups.set(rawLabel, {
        label: rawLabel,
        apiLabel: apiText,
        count: 1,
        vendor,
      });
    }
  }
  if (groups.size === 0 && data.deviceWork > 0) {
    const vendor = detectAcceleratorVendor(undefined, data.acceleratorApis);
    groups.set('Accelerator', {
      label: apiText ? `${apiText} accelerator` : 'Accelerator',
      apiLabel: undefined,
      count: 1,
      vendor,
    });
  }
  return [...groups.values()];
}

interface OverviewAttrs {
  readonly trace: Trace;
  readonly spans?: ReadonlyArray<ProfilerSpan>;
  readonly error?: string;
  readonly subpage?: string;
  readonly embedded?: {tab: string; select: (tab: string) => void};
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

function spanAcceleratorPresentation(span: ProfilerSpan) {
  const vendors = new Map<string, AcceleratorVendorInfo>();
  const hardware = span.acceleratorLabels?.map((name) => {
    const api = name.startsWith('GPU_API_') ? name : undefined;
    const vendor = api
      ? detectAcceleratorVendor(undefined, [api])
      : detectAcceleratorVendor(name);
    vendors.set(vendor.key, vendor);
    if (!api) return name;
    const apiLabel = api.slice('GPU_API_'.length).replaceAll('_', ' ');
    return vendor.key === 'generic'
      ? apiLabel
      : `${vendor.label} (${apiLabel})`;
  });
  const hardwareText = hardware?.join(', ');
  return {
    hardwareText,
    icons: hardwareText
      ? m(
          'span.pf-pytorch-span-accelerator-icons',
          {'role': 'img', 'aria-label': hardwareText, 'title': hardwareText},
          [...vendors.values()].map(renderAcceleratorVendorIcon),
        )
      : undefined,
  };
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
  private data?: ProfilerSpanData;
  private error?: string;
  private requestId = 0;
  private readonly expandedFunctions = new Set<string>();
  private readonly expandedOperators = new Set<string>();
  private readonly expandedDevices = new Set<number>();
  private readonly expandedDeviceGraphs = new Set<number>();
  private readonly expandedKernelsByDevice = new Map<number, Set<string>>();
  private focusedFunction?: string;
  private focusedOperator?: string;
  private focusedKernel?: string;
  private focusedKernelDeviceId?: number;
  private baselineKernel?: KernelSummary;
  private baselineRank?: RankSummary;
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

  private getExpandedKernels(deviceId: number): Set<string> {
    let set = this.expandedKernelsByDevice.get(deviceId);
    if (!set) {
      set = new Set<string>();
      this.expandedKernelsByDevice.set(deviceId, set);
    }
    return set;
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
      this.expandedFunctions.clear();
      this.expandedOperators.clear();
      this.expandedDevices.clear();
      this.expandedDeviceGraphs.clear();
      this.expandedKernelsByDevice.clear();
      this.focusedFunction = undefined;
      this.focusedOperator = undefined;
      this.focusedKernel = undefined;
      this.focusedKernelDeviceId = undefined;
      this.baselineKernel = undefined;
      this.baselineRank = undefined;
      this.bannerFilesExpanded = false;
      this.archiveFiles = [];
      this.requestId++;
      if (!embedded) this.loadArchiveFiles(trace);
    }
    const firstSpan = spans?.[0];
    if (
      spans !== undefined &&
      firstSpan !== undefined &&
      !spans.some((span) => span.id === this.selectedSpanId)
    ) {
      this.selectSpan(trace, firstSpan);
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
    return m(
      '.pf-pytorch-overview__banner.pf-pytorch-overview__banner--multi',
      {
        'role': 'button',
        'tabindex': 0,
        'aria-expanded': String(this.bannerFilesExpanded),
        'aria-label': this.bannerFilesExpanded
          ? 'Collapse trace files list'
          : `Show all ${files.length} trace files`,
        'onclick': () => {
          this.bannerFilesExpanded = !this.bannerFilesExpanded;
        },
        'onkeydown': (e: KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            this.bannerFilesExpanded = !this.bannerFilesExpanded;
          }
        },
      },
      m(
        '.pf-pytorch-overview__banner-row',
        m(Icon, {icon: 'description'}),
        m('span.pf-pytorch-overview__banner-primary', files[0]),
        m(
          'span.pf-pytorch-overview__banner-count',
          this.bannerFilesExpanded
            ? `${files.length} files`
            : `+${files.length - 1} more`,
        ),
        m(Icon, {
          icon: this.bannerFilesExpanded ? 'expand_less' : 'expand_more',
          className: 'pf-pytorch-overview__banner-chevron',
        }),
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
      this.expandedFunctions.clear();
      this.expandedOperators.clear();
      this.expandedDevices.clear();
      this.expandedDeviceGraphs.clear();
      this.expandedKernelsByDevice.clear();
      this.focusedFunction = undefined;
      this.focusedOperator = undefined;
      this.focusedKernel = undefined;
      this.focusedKernelDeviceId = undefined;
      this.baselineKernel = undefined;
      this.baselineRank = undefined;
    }
    const cache = getTraceSpanCache(trace);
    this.selectedSpanId = span.id;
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

  view({attrs: {trace, spans, error, subpage, embedded}}: m.CVnode<OverviewAttrs>) {
    const data = this.data;
    const span = spans?.find(
      (candidate) => candidate.id === this.selectedSpanId,
    );
    if (embedded) {
      // The agent owns the profile picker, tabs, URL and split-pane controls.
      return m('.pf-pytorch-overview.pf-pytorch-overview--embedded',
        m('.pf-pytorch-overview__content',
          this.renderTab(trace, embedded.tab, embedded.select)));
    }
    const effectiveSubpage = overviewSubpage(trace, subpage);
    const requested =
      effectiveSubpage === '/kernels'
        ? 'accelerator'
        : effectiveSubpage?.slice(1) || 'summary';
    const loadingSpan = span !== undefined && !data && !this.error;
    const hasTensorInputs = (data?.tensorInputs.length ?? 0) > 0;
    const customTabStore = getCustomTabStore(trace);
    const customTabs = customTabStore.listTabs();
    const tabs: Array<{
      readonly key: string;
      readonly title: string;
      readonly icon: string;
      readonly closable?: boolean;
      readonly onClose?: () => void;
    }> = [{key: 'summary', title: 'Summary', icon: 'dashboard'}];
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
      if (!data || !isWorkloadOnlySpan(data) || requested === 'operators') {
        tabs.push({key: 'operators', title: 'Operators', icon: 'functions'});
      }
      if (hasTensorInputs || (!data && requested === 'tensors')) {
        tabs.push({key: 'tensors', title: 'Tensors', icon: 'view_array'});
      }
      if (
        (data?.timing.markers.length ?? 0) > 0 ||
        (!data && requested === 'steps')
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
              trace.commands?.hasCommand?.('dev.agentprof.Agentprof.OpenOverview') &&
                m(Button, {
                  label: 'Agent turns',
                  'aria-label': 'Agent turns',
                  icon: 'arrow_back',
                  variant: ButtonVariant.Outlined,
                  onclick: () => trace.navigate(traceHref(trace, '/agentprof/turns')),
                }),
              data &&
                span &&
                ((spans?.length ?? 0) > 1 ||
                  activeBaselineRun !== undefined) &&
                (() => {
                  const isCurrentBaseline =
                    activeBaselineRun?.trace === trace &&
                    activeBaselineRun.spanId === span.id;
                  const spanIndex = spans ? spans.indexOf(span) : 0;
                  const titlePrefix = trace.traceInfo.traceTitle
                    ? `${trace.traceInfo.traceTitle} · `
                    : '';
                  const normalizedName = normalizeSpanName(span.name);
                  const runLabel = [
                    `${titlePrefix}Profile ${spanIndex + 1}`,
                    normalizedName !== 'Profile' ? normalizedName : undefined,
                    Duration.humanise(span.duration),
                  ]
                    .filter(Boolean)
                    .join(' · ');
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
                      } else {
                        activeBaselineRun = {
                          trace,
                          spanId: span.id,
                          label: runLabel,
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
          trace.commands?.hasCommand?.('dev.agentprof.Agentprof.OpenOverview') &&
            m('p.pf-pytorch-workload__message',
              'Showing the full PyTorch profile. For individual model requests, open Agent turns.'),
          isLoadTimingsVisible() &&
            data?.loadTimings &&
            this.renderLoadTimingsCard(data.loadTimings, data.totalLoadMs),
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
    const elapsedMs = Math.max(
      0,
      performance.now() - this.spanDiscoveryStartedAtMs,
    );
    return m(
      '.pf-pytorch-overview__content',
      m(
        Card,
        {className: 'pf-pytorch-workload pf-pytorch-loading', role: 'status'},
        m(
          '.pf-pytorch-loading__header',
          m('h2', 'Loading profiles…'),
          m(
            'span.pf-pytorch-loading__badge',
            `Elapsed ${formatStepDurationMs(elapsedMs)}`,
          ),
        ),
        m(
          '.pf-pytorch-loading__bar.pf-pytorch-loading__bar--indeterminate',
          m('.pf-pytorch-loading__fill'),
        ),
        m(
          '.pf-pytorch-loading__active',
          m('span.pf-pytorch-loading__pulse'),
          m(
            '.pf-pytorch-loading__active-text',
            m('strong', 'Discovering captured profiles and workloads'),
            m(
              'span',
              'Scanning PyTorch Profiler and Workload tracks and grouping multi-rank profiles',
            ),
          ),
        ),
      ),
    );
  }

  private renderSpanLoadProgress(): m.Children {
    const prog = this.loadProgress;
    if (!prog) {
      return m(
        Card,
        {className: 'pf-pytorch-workload pf-pytorch-loading', role: 'status'},
        m('.pf-pytorch-loading__header', m('h2', 'Loading profile…')),
        m(
          '.pf-pytorch-loading__bar.pf-pytorch-loading__bar--indeterminate',
          m('.pf-pytorch-loading__fill'),
        ),
      );
    }
    const now = performance.now();
    const elapsedMs = Math.max(prog.elapsedMs, now - prog.startedAtMs);
    const pct =
      prog.totalSteps > 0
        ? Math.round((prog.completedSteps / prog.totalSteps) * 100)
        : 0;
    const stepNum = Math.min(prog.totalSteps, prog.currentStepIndex + 1);
    return m(
      Card,
      {className: 'pf-pytorch-workload pf-pytorch-loading', role: 'status'},
      m(
        '.pf-pytorch-loading__header',
        m('h2', 'Loading profile…'),
        m(
          'span.pf-pytorch-loading__badge',
          `Step ${stepNum} of ${prog.totalSteps} · ${pct}% · ${formatStepDurationMs(elapsedMs)}`,
        ),
      ),
      m(
        '.pf-pytorch-loading__bar',
        m('.pf-pytorch-loading__fill', {style: {width: `${pct}%`}}),
      ),
      m(
        '.pf-pytorch-loading__active',
        m('span.pf-pytorch-loading__pulse'),
        m(
          '.pf-pytorch-loading__active-text',
          m('strong', prog.currentStepLabel),
          m('span', prog.currentStepDetail),
        ),
      ),
      this.renderStepTimingList(prog.steps, now),
    );
  }

  private renderLoadTimingsCard(
    steps: ReadonlyArray<SpanLoadStepTiming>,
    totalLoadMs?: number,
  ): m.Children {
    return m(
      Card,
      {
        className:
          'pf-pytorch-workload pf-pytorch-loading pf-pytorch-loading--timings',
      },
      m(
        '.pf-pytorch-loading__header',
        m('h2', 'Profile query timings'),
        totalLoadMs !== undefined &&
          m(
            'span.pf-pytorch-loading__badge',
            `Total ${formatStepDurationMs(totalLoadMs)} across ${steps.length} steps`,
          ),
      ),
      this.renderStepTimingList(steps, performance.now()),
    );
  }

  private renderStepTimingList(
    steps: ReadonlyArray<SpanLoadStepTiming>,
    nowMs: number,
  ): m.Children {
    return m(
      'ol.pf-pytorch-loading__steps',
      steps.map((step, idx) => {
        const runningMs =
          step.status === 'running' && step.startedAtMs !== undefined
            ? Math.max(0, nowMs - step.startedAtMs)
            : undefined;
        const rightText =
          step.status === 'done'
            ? [
                step.rows !== undefined
                  ? `${step.rows.toLocaleString()} ${step.rows === 1 ? 'row' : 'rows'}`
                  : undefined,
                step.durationMs !== undefined
                  ? formatStepDurationMs(step.durationMs)
                  : undefined,
              ]
                .filter(Boolean)
                .join(' · ')
            : step.status === 'running'
              ? runningMs !== undefined
                ? `${formatStepDurationMs(runningMs)}…`
                : 'running…'
              : step.status === 'skipped'
                ? 'skipped'
                : 'pending';
        return m(
          'li.pf-pytorch-loading__step',
          {
            key: step.id,
            className: `pf-pytorch-loading__step--${step.status}`,
          },
          step.status === 'running'
            ? m('span.pf-pytorch-loading__pulse')
            : m(Icon, {
                icon:
                  step.status === 'done'
                    ? 'check_circle'
                    : step.status === 'skipped'
                      ? 'remove_circle_outline'
                      : 'radio_button_unchecked',
              }),
          m(
            '.pf-pytorch-loading__step-body',
            m(
              'span.pf-pytorch-loading__step-title',
              `${idx + 1}. ${step.label}`,
            ),
            m('span.pf-pytorch-loading__step-detail', step.detail),
          ),
          m('span.pf-pytorch-loading__step-time', rightText),
        );
      }),
    );
  }

  private renderTab(
    trace: Trace,
    tab: string,
    select = (key: string) => navigate(trace, '/pytorch/' + key),
  ): m.Children {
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
    if (tab === 'steps') return m(StepsCard, {trace, data});
    const baseline =
      activeBaselineRun && activeBaselineRun.data !== data
        ? activeBaselineRun.data
        : undefined;
    if (tab === 'workload') {
      return m(WorkloadCard, {trace, data, baseline});
    }
    const totalSelf = data.operators.reduce((sum, op) => sum + op.self, 0n);
    const inspectFunction = (name: string) => {
      this.expandedFunctions.add(name);
      this.focusedFunction = name;
      select('functions');
    };
    const inspectOperator = (name: string) => {
      this.expandedOperators.add(name);
      this.focusedOperator = name;
      select('operators');
    };
    const inspectKernel = (name: string, deviceId?: number) => {
      const targetDevice =
        deviceId !== undefined
          ? data.acceleratorDevices.find((dev) => dev.id === deviceId)
          : data.acceleratorDevices.find((dev) =>
              dev.kernels?.some((k) => k.name === name),
            );
      const targetId = targetDevice?.id ?? 0;
      this.expandedDevices.add(targetId);
      this.getExpandedKernels(targetId).add(name);
      this.focusedKernel = name;
      this.focusedKernelDeviceId = targetId;
      select('accelerator');
    };
    if (tab === 'ranks') {
      return m(
        Card,
        {className: 'pf-pytorch-workload pf-pytorch-ranks-card'},
        m('h2', 'Recorded ranks'),
        m(
          'p.pf-pytorch-workload__message',
          'Compare step execution, compute vs. collective kernel time, and activity across loaded ranks to identify stragglers. Expand a rank to inspect its step timeline.',
        ),
        m(RankSummaryTable, {
          trace,
          ranks: data.ranksSummary ?? [],
          spanDuration: data.span.duration,
          apis: data.acceleratorApis,
          baselineRank: this.baselineRank,
          onSetBaseline: (r) => {
            this.baselineRank = r;
          },
        }),
      );
    }
    if (tab === 'functions') {
      return m(
        Card,
        {className: 'pf-pytorch-workload'},
        m('h2', 'Recorded functions'),
        functionExplanation(),
        m(FunctionList, {
          trace,
          functions: data.functions,
          spanDuration: data.span.duration,
          defaultLimit: 10,
          maxOperators: 10,
          expanded: this.expandedFunctions,
          focusedFunction: this.focusedFunction,
          onFocusFunction: inspectFunction,
          onInspectOperator: inspectOperator,
          onInspectKernel: inspectKernel,
        }),
      );
    }
    if (tab === 'operators') {
      return m(
        Card,
        {className: 'pf-pytorch-workload'},
        m('h2', 'Recorded operators'),
        operatorExplanation(),
        m(OperatorTable, {
          trace,
          operators: data.operators,
          totalSelf,
          defaultLimit: 10,
          expanded: this.expandedOperators,
          focusedOperator: this.focusedOperator,
          onFocusOperator: inspectOperator,
          onFocusKernel: inspectKernel,
        }),
      );
    }
    if (tab === 'tensors') {
      return m(
        Card,
        {className: 'pf-pytorch-workload'},
        m('h2', 'Recorded tensor inputs'),
        m(
          'p.pf-pytorch-workload__message',
          'Observed operator inputs grouped by shape, dtype, and strides. These are not a global model configuration or a complete tensor lifetime graph. Input device placement was not recorded by this schema.',
        ),
        m(TensorInputTable, {
          inputs: data.tensorInputs,
          defaultLimit: 10,
          onFocusOperator: inspectOperator,
        }),
      );
    }
    if (tab === 'memory') {
      return m(
        Card,
        {className: 'pf-pytorch-workload'},
        m('h2', 'Tensor memory'),
        m(
          'p.pf-pytorch-workload__message',
          'Observed allocation peaks and timeline within the selected profile. Tensor allocator events are not process RSS or total device usage. Reserved memory is allocator-specific.',
        ),
        m(MemoryTable, {
          trace,
          data,
          onFocusOperator: inspectOperator,
        }),
      );
    }
    if (tab === 'accelerator') {
      const devices: ReadonlyArray<AcceleratorDevice> =
        data.acceleratorDevices.length > 0
          ? data.acceleratorDevices
          : [
              {
                id: 0,
                index: 0,
                name: null,
                vendor: null,
                deviceWork: data.deviceWork,
                kernelCount: data.kernelCount,
                kernelTime: data.kernelTime,
                busyTime: data.deviceBusyTime ?? data.kernelTime,
                emptyTime:
                  data.commandBufferEmptyTime ??
                  (data.span.duration > data.kernelTime
                    ? data.span.duration - data.kernelTime
                    : 0n),
                streamCount: 1,
                utilizationPct: data.deviceUtilizationPct ?? null,
                memoryUtilizationPct: data.memoryUtilizationPct ?? null,
                memoryTransferCount: data.memoryTransferCount ?? 0,
                memoryTransferBytes: data.memoryTransferBytes ?? 0,
                memoryTransferTime: data.memoryTransferTime ?? 0n,
                hbmBytes: data.hbmBytes ?? null,
                llcBytes: data.llcBytes ?? null,
                peakMemoryBytes: data.peakMemoryBytes ?? null,
                kernels: data.kernels,
              },
            ];
      return devices.map((device) => {
        const devKernels =
          device.kernels ??
          (devices.length === 1
            ? data.kernels
            : data.kernels.filter((k) => (k.ugpu ?? 0) === device.id));
        const devKernelCount = device.kernelCount ?? data.kernelCount;
        const devKernelTime = device.kernelTime ?? data.kernelTime;
        const devBusy =
          device.busyTime ??
          data.deviceBusyTime ??
          (devKernelTime > data.span.duration
            ? data.span.duration
            : devKernelTime);
        const devEmpty =
          device.emptyTime ??
          data.commandBufferEmptyTime ??
          (data.span.duration > devBusy ? data.span.duration - devBusy : 0n);
        const spanDur = Number(data.span.duration);
        const busyPct = spanDur > 0 ? (Number(devBusy) / spanDur) * 100 : 0;
        const emptyPct = spanDur > 0 ? (Number(devEmpty) / spanDur) * 100 : 0;
        const {label: deviceLabel, vendor} = acceleratorPresentation(
          device,
          data.acceleratorApis,
          devices.length > 1,
        );
        const hasDevUtil =
          device.utilizationPct !== null && device.utilizationPct !== undefined;
        const hasMemUtil =
          device.memoryUtilizationPct !== null &&
          device.memoryUtilizationPct !== undefined;
        const devHbmBytes = device.hbmBytes ?? 0;
        const devLlcBytes = device.llcBytes ?? 0;
        const devTransferCount = device.memoryTransferCount ?? 0;
        const devTransferBytes = device.memoryTransferBytes ?? 0;
        const devTransferTime = device.memoryTransferTime ?? 0n;
        const devTrafficBytes =
          devHbmBytes > 0 ? devHbmBytes : devTransferBytes;
        const devBwDurationNs =
          devHbmBytes > 0
            ? Number(devKernelTime > 0n ? devKernelTime : devBusy)
            : Number(devTransferTime);
        const devBandwidthGBps =
          devTrafficBytes > 0 && devBwDurationNs > 0
            ? devTrafficBytes / 1e9 / (devBwDurationNs / 1e9)
            : undefined;
        const trafficSubtitle =
          devHbmBytes > 0
            ? devLlcBytes > 0
              ? `${formatMemoryBytes(devLlcBytes)} LLC${devTransferBytes > 0 ? ` · ${formatMemoryBytes(devTransferBytes)} DMA` : ''}`
              : 'HBM counter traffic'
            : devTransferBytes > 0
              ? 'DMA, memcpy & memset traffic'
              : 'No memory traffic recorded';
        const bandwidthSubtitle =
          devHbmBytes > 0
            ? 'Sustained HBM throughput'
            : devBandwidthGBps !== undefined
              ? 'Effective transfer rate'
              : 'No bandwidth data';
        const transferSubtitle =
          devTransferTime > 0n
            ? `${Duration.humanise(devTransferTime)} transfer time`
            : 'No transfer slices';
        const memUtilSubtitle = hasMemUtil
          ? device.llcReadHitRatePct !== null &&
            device.llcReadHitRatePct !== undefined
            ? `LLC read hit ${device.llcReadHitRatePct.toFixed(1)}%`
            : 'Measured from device counters'
          : 'No counter tracks';
        const isExpanded = this.expandedDevices.has(device.id);
        const toggleDevice = () => {
          if (this.expandedDevices.has(device.id)) {
            this.expandedDevices.delete(device.id);
          } else {
            this.expandedDevices.add(device.id);
          }
        };
        const devGraphs = device.cudaGraphs ?? [];
        const devGraphReplays = devGraphs.reduce(
          (sum, g) => sum + g.replayCount,
          0,
        );
        const devVendor = detectAcceleratorVendor(
          `${device.vendor ?? ''} ${device.name ?? ''}`.trim() || undefined,
          data.acceleratorApis,
        );
        const graphApiLabel = devVendor.key === 'amd' ? 'HIP' : 'CUDA';
        const graphWord = devGraphs.length === 1 ? 'graph' : 'graphs';
        const replayWord = devGraphReplays === 1 ? 'replay' : 'replays';
        const isGraphsExpanded = this.expandedDeviceGraphs.has(device.id);
        const toggleDeviceGraphs = () => {
          if (this.expandedDeviceGraphs.has(device.id)) {
            this.expandedDeviceGraphs.delete(device.id);
          } else {
            this.expandedDeviceGraphs.add(device.id);
          }
        };
        const baseDevice = baseline
          ? (baseline.acceleratorDevices.find(
              (d) => d.index === device.index,
            ) ??
            baseline.acceleratorDevices.find((d) => d.id === device.id) ??
            baseline.acceleratorDevices[0])
          : undefined;
        const baseSpanDur = baseline ? Number(baseline.span.duration) : 0;
        const baseDevKernelTime =
          baseDevice?.kernelTime ?? baseline?.kernelTime;
        const baseDevBusy =
          baseDevice !== undefined || baseline !== undefined
            ? (baseDevice?.busyTime ??
              baseline?.deviceBusyTime ??
              baseDevKernelTime)
            : undefined;
        const baseBusyPct =
          baseDevBusy !== undefined && baseSpanDur > 0
            ? (Number(baseDevBusy) / baseSpanDur) * 100
            : undefined;
        const baseDevKernelCount =
          baseDevice?.kernelCount ?? baseline?.kernelCount;
        const baseDevUtil =
          baseDevice?.utilizationPct ?? baseline?.deviceUtilizationPct ?? null;
        const baseDevMemUtil =
          baseDevice?.memoryUtilizationPct ??
          baseline?.memoryUtilizationPct ??
          null;
        const baseDevHbmBytes = baseDevice?.hbmBytes ?? baseline?.hbmBytes ?? 0;
        const baseDevTransferCount =
          baseDevice?.memoryTransferCount ?? baseline?.memoryTransferCount;
        const baseDevTransferBytes =
          baseDevice?.memoryTransferBytes ?? baseline?.memoryTransferBytes ?? 0;
        const baseDevTransferTime =
          baseDevice?.memoryTransferTime ?? baseline?.memoryTransferTime ?? 0n;
        const baseDevTrafficBytes =
          baseDevHbmBytes > 0 ? baseDevHbmBytes : baseDevTransferBytes;
        const baseDevBwDurationNs =
          baseDevHbmBytes > 0
            ? Number(
                (baseDevKernelTime ?? 0n) > 0n
                  ? baseDevKernelTime!
                  : (baseDevBusy ?? 0n),
              )
            : Number(baseDevTransferTime);
        const baseDevBandwidthGBps =
          baseDevTrafficBytes > 0 && baseDevBwDurationNs > 0
            ? baseDevTrafficBytes / 1e9 / (baseDevBwDurationNs / 1e9)
            : undefined;
        const kernelTypeWord =
          devKernels.length === 1 ? 'kernel type' : 'kernel types';
        return m(
          Card,
          {
            key: device.id,
            className: 'pf-pytorch-workload pf-pytorch-accelerator-device',
          },
          m(
            'h2.pf-pytorch-accelerator-heading',
            renderAcceleratorVendorIcon(vendor),
            m('span', deviceLabel),
          ),
          m(
            'dl.pf-pytorch-workload__metrics',
            metricBox(
              'Device busy',
              Duration.humanise(devBusy),
              `${busyPct.toFixed(1)}% of profile`,
              busyPct,
              formatDurationDelta(devBusy, baseDevBusy),
              baseBusyPct,
            ),
            metricBox(
              'Queue occupancy',
              `${busyPct.toFixed(1)}%`,
              `${Duration.humanise(devEmpty)} (${emptyPct.toFixed(1)}%) empty`,
              busyPct,
              formatPctDelta(busyPct, baseBusyPct, 'higher_is_better'),
              baseBusyPct,
            ),
            metricBox(
              'Kernel launches',
              devKernelCount.toLocaleString(),
              `${devKernels.length.toLocaleString()} ${kernelTypeWord}`,
              undefined,
              formatCountDelta(devKernelCount, baseDevKernelCount),
            ),
            metricBox(
              'Compute utilization',
              hasDevUtil ? `${device.utilizationPct!.toFixed(1)}%` : 'N/A',
              hasDevUtil
                ? 'Measured from device counters'
                : 'No counter tracks',
              device.utilizationPct ?? undefined,
              formatPctDelta(
                device.utilizationPct,
                baseDevUtil,
                'higher_is_better',
              ),
              baseDevUtil ?? undefined,
            ),
            metricBox(
              'Memory traffic',
              devTrafficBytes > 0 ? formatMemoryBytes(devTrafficBytes) : 'N/A',
              trafficSubtitle,
              undefined,
              baseline
                ? formatBytesDelta(devTrafficBytes, baseDevTrafficBytes)
                : undefined,
            ),
            metricBox(
              'Memory bandwidth',
              devBandwidthGBps !== undefined
                ? formatBandwidthGBps(devBandwidthGBps)
                : 'N/A',
              bandwidthSubtitle,
              undefined,
              formatBandwidthDelta(
                devBandwidthGBps,
                baseDevBandwidthGBps,
                'higher_is_better',
              ),
            ),
            metricBox(
              'Memory transfers',
              devTransferCount.toLocaleString(),
              transferSubtitle,
              undefined,
              formatCountDelta(devTransferCount, baseDevTransferCount),
            ),
            metricBox(
              'Memory utilization',
              hasMemUtil
                ? `${device.memoryUtilizationPct!.toFixed(1)}%`
                : 'N/A',
              memUtilSubtitle,
              device.memoryUtilizationPct ?? undefined,
              formatPctDelta(
                device.memoryUtilizationPct,
                baseDevMemUtil,
                'higher_is_better',
              ),
              baseDevMemUtil ?? undefined,
            ),
          ),
          m(
            'dl.pf-pytorch-context',
            metric(
              'Cumulative kernel time',
              `${Duration.humanise(devKernelTime)} across ${devKernels.length.toLocaleString()} ${kernelTypeWord}`,
            ),
            metric(
              'Active streams / queues',
              (device.streamCount ?? 1).toLocaleString(),
            ),
            ...(device.peakMemoryBytes !== null &&
            device.peakMemoryBytes !== undefined &&
            device.peakMemoryBytes > 0
              ? [
                  metric(
                    'Peak device memory',
                    formatMemoryBytes(device.peakMemoryBytes),
                  ),
                ]
              : []),
          ),
          ...(devGraphs.length > 0
            ? [
                m(
                  '.pf-pytorch-device-kernels-header.pf-pytorch-device-row',
                  {
                    onclick: toggleDeviceGraphs,
                  },
                  m(
                    '.pf-pytorch-device-kernels-header__info',
                    m('h3.pf-pytorch-subheading', `${graphApiLabel} graphs`),
                    m(
                      'p.pf-pytorch-workload__message',
                      isGraphsExpanded
                        ? `Showing ${devGraphs.length.toLocaleString()} captured ${graphApiLabel} ${graphWord} (${devGraphReplays.toLocaleString()} ${replayWord}).`
                        : `Expand to inspect ${devGraphs.length.toLocaleString()} captured ${graphApiLabel} ${graphWord}, stream swimlanes, critical path, and kernel dependency topology.`,
                    ),
                  ),
                  m(Button, {
                    'icon': isGraphsExpanded ? 'expand_less' : 'expand_more',
                    'label': isGraphsExpanded
                      ? 'Hide graphs'
                      : `Show ${devGraphs.length.toLocaleString()} ${graphWord}`,
                    'aria-expanded': String(isGraphsExpanded),
                    'variant': ButtonVariant.Outlined,
                    'compact': true,
                    'onclick': (e: MouseEvent) => {
                      e.stopPropagation();
                      toggleDeviceGraphs();
                    },
                  }),
                ),
                isGraphsExpanded &&
                  m(CudaGraphSection, {
                    trace,
                    graphs: devGraphs,
                    deviceKernelTime: devKernelTime,
                    defaultLimit: 10,
                    graphKindLabel: graphApiLabel,
                  }),
              ]
            : []),
          devKernels.length > 0
            ? [
                m(
                  '.pf-pytorch-device-kernels-header.pf-pytorch-device-row',
                  {
                    onclick: toggleDevice,
                  },
                  m(
                    '.pf-pytorch-device-kernels-header__info',
                    m('h3.pf-pytorch-subheading', 'Device kernels'),
                    m(
                      'p.pf-pytorch-workload__message',
                      isExpanded
                        ? `Showing ${devKernels.length.toLocaleString()} compute ${kernelTypeWord} (${devKernelCount.toLocaleString()} launches).`
                        : `Expand to inspect ${devKernels.length.toLocaleString()} compute ${kernelTypeWord}, occupancy, and launch statistics.`,
                    ),
                  ),
                  m(Button, {
                    'icon': isExpanded ? 'expand_less' : 'expand_more',
                    'label': isExpanded
                      ? 'Hide kernels'
                      : `Show ${devKernels.length.toLocaleString()} ${kernelTypeWord}`,
                    'aria-expanded': String(isExpanded),
                    'variant': ButtonVariant.Outlined,
                    'compact': true,
                    'onclick': (e: MouseEvent) => {
                      e.stopPropagation();
                      toggleDevice();
                    },
                  }),
                ),
                isExpanded &&
                  m(KernelTable, {
                    trace,
                    kernels: devKernels,
                    totalKernelTime: devKernelTime,
                    defaultLimit: 10,
                    expanded: this.getExpandedKernels(device.id),
                    focusedKernel:
                      this.focusedKernelDeviceId === device.id
                        ? this.focusedKernel
                        : undefined,
                    baselineKernel: this.baselineKernel,
                    onSetBaseline: (k) => {
                      this.baselineKernel = k;
                    },
                    onFocusKernel: (name) => inspectKernel(name, device.id),
                  }),
              ]
            : m('p', 'No compute kernel identities recorded.'),
        );
      });
    }
    const workloadOnly = isWorkloadOnlySpan(data);
    return [
      m(
        Card,
        {className: 'pf-pytorch-workload pf-pytorch-overview__summary'},
        data.workloadMetrics
          ? m(
              'header.pf-pytorch-overview__card-heading',
              m('h2', 'What happened in this recording?'),
              m(Button, {
                label: 'Explore workload',
                icon: 'arrow_forward',
                onclick: () => navigate(trace, '/pytorch/workload'),
              }),
            )
          : m('h2', 'What happened in this recording?'),
        m(
          'p.pf-pytorch-workload__message',
          workloadOnly
            ? 'Detected workload type and benchmark throughput and latency metrics for the selected profile.'
            : 'Detected workload type, key performance and topology metrics, and step cadence for the selected profile.',
        ),
        renderWorkloadHighlights(data, baseline),
        data.functions.length > 0 &&
          m(RecordingWaterfall, {
            trace,
            span: data.span,
            functions: data.functions,
            deviceBusyTime: data.deviceBusyTime ?? data.kernelTime,
            onFocusFunction: inspectFunction,
          }),
        m(
          'p.pf-pytorch-workload__scope',
          workloadOnly
            ? 'Recorded benchmark summary metrics for this workload window. No PyTorch Profiler trace was captured for this profile.'
            : 'Recorded operator calls in this process and profiling window. A profile is a collection window, not an entire workload run.',
        ),
        workloadOnly
          ? m(
              'dl.pf-pytorch-context',
              metric('Profile type', 'Workload (no PyTorch Profiler trace)'),
              metric(
                'Engine',
                formatWorkloadEngine(data.workloadMetrics?.engine) ??
                  'Not recorded',
              ),
              ...(data.workloadMetrics?.batchSize !== null &&
              data.workloadMetrics?.batchSize !== undefined &&
              Number.isFinite(data.workloadMetrics.batchSize) &&
              data.workloadMetrics.batchSize >= 1
                ? [
                    metric(
                      'Batch size',
                      Math.round(
                        data.workloadMetrics.batchSize,
                      ).toLocaleString(),
                    ),
                  ]
                : []),
              ...(data.workloadMetrics?.maxConcurrency !== null &&
              data.workloadMetrics?.maxConcurrency !== undefined &&
              Number.isFinite(data.workloadMetrics.maxConcurrency) &&
              data.workloadMetrics.maxConcurrency >= 1
                ? [
                    metric(
                      'Concurrency',
                      Math.round(
                        data.workloadMetrics.maxConcurrency,
                      ).toLocaleString(),
                    ),
                  ]
                : []),
              ...(data.workloadMetrics?.label
                ? [metric('Configuration', data.workloadMetrics.label)]
                : []),
            )
          : m(
              'dl.pf-pytorch-context',
              metric(
                'Process',
                data.context.pids && data.context.pids.length > 1
                  ? `${data.context.pids.length} processes (PID ${data.context.pids.join(', ')})`
                  : data.context.pid === null
                    ? (data.context.processName ?? 'Not recorded')
                    : data.context.processName
                      ? `${data.context.processName} (PID ${data.context.pid})`
                      : 'PID ' + data.context.pid,
              ),
              ...(data.deviceWork === 0
                ? [metric('Acceleration', accelerationLabel(data))]
                : []),
              metric(
                'Collection coverage',
                [
                  data.inputCalls ? 'Input metadata' : 'No input metadata',
                  data.pythonCalls
                    ? 'Python call context'
                    : 'No Python context',
                  data.memory.length
                    ? 'Tensor memory events'
                    : 'No memory events',
                ].join(' · '),
              ),
            ),
      ),
      (data.ranksSummary?.length ?? 0) > 1 &&
        m(
          Card,
          {className: 'pf-pytorch-workload pf-pytorch-ranks-card'},
          m(
            'header.pf-pytorch-overview__card-heading',
            m('h2', 'Is any of the ranks a straggler?'),
            m(Button, {
              label: 'Explore ranks',
              icon: 'arrow_forward',
              onclick: () => navigate(trace, '/pytorch/ranks'),
            }),
          ),
          m(
            'p.pf-pytorch-workload__message',
            'Compare step execution, compute vs. collective kernel time, and activity across loaded ranks to identify stragglers. Expand a rank to inspect its step timeline.',
          ),
          m(RankSummaryTable, {
            trace,
            ranks: data.ranksSummary!,
            spanDuration: data.span.duration,
            apis: data.acceleratorApis,
            baselineRank: this.baselineRank,
            onSetBaseline: (r) => {
              this.baselineRank = r;
            },
          }),
        ),
      data.deviceWork > 0 &&
        renderSummaryAcceleratorsCard(trace, data, baseline),
      data.functions.length > 0 &&
        m(
          Card,
          {className: 'pf-pytorch-workload'},
          m(
            'header.pf-pytorch-overview__card-heading',
            m('h2', 'In what functions did we spend most time?'),
            m(Button, {
              label: 'Explore functions',
              icon: 'arrow_forward',
              onclick: () => navigate(trace, '/pytorch/functions'),
            }),
          ),
          functionExplanation(),
          m(FunctionList, {
            trace,
            functions: data.functions,
            spanDuration: data.span.duration,
            limit: 5,
            onInspect: inspectFunction,
          }),
        ),
      !workloadOnly &&
        m(
          Card,
          {className: 'pf-pytorch-workload'},
          m(
            'header.pf-pytorch-overview__card-heading',
            m('h2', 'What operators were used the most?'),
            m(Button, {
              label: 'Explore operators',
              icon: 'arrow_forward',
              onclick: () => navigate(trace, '/pytorch/operators'),
            }),
          ),
          operatorExplanation(),
          m(OperatorTable, {
            trace,
            operators: data.operators,
            totalSelf,
            limit: 5,
            onInspect: inspectOperator,
          }),
        ),
    ];
  }
}

function isWorkloadOnlySpan(data: ProfilerSpanData): boolean {
  return (
    data.workloadMetrics !== undefined &&
    data.operatorCalls === 0 &&
    data.deviceWork === 0 &&
    data.timing.markers.length === 0 &&
    data.functions.length === 0 &&
    data.operators.length === 0 &&
    data.memory.length === 0 &&
    data.tensorInputs.length === 0
  );
}

function functionExplanation(): m.Children {
  return m(
    'p.pf-pytorch-workload__message',
    'Annotated regions from torch.profiler.record_function, ranked by total elapsed time with the operators executed inside each function.',
  );
}

function operatorExplanation(): m.Children {
  return m(
    'p.pf-pytorch-workload__message',
    'Host-side operator calls, ranked by self elapsed time. Inclusive elapsed includes nested work; self elapsed excludes child calls. These are not on-core CPU time or accelerator execution time.',
  );
}

function accelerationLabel(data: ProfilerSpanData): string {
  if (data.deviceWork === 0) {
    return data.acceleratorApis.length
      ? 'Accelerator runtime recorded, but no device execution captured (' +
          data.acceleratorApis.join(', ') +
          ')'
      : 'No accelerator activity recorded';
  }
  const devices = data.acceleratorDevices.map(
    (device) => device.name ?? device.vendor ?? 'Unnamed accelerator',
  );
  return (
    [...data.acceleratorApis, ...devices].join(' · ') ||
    'Device activity recorded; identity not recorded'
  );
}

export interface WorkloadHighlights {
  readonly kind: 'Training' | 'Inference';
  readonly kindIcon: string;
  readonly kindSubtitle: string;
  readonly worldSizeValue: string;
  readonly worldSizeSubtitle: string;
  readonly ranksLoadedValue: string;
  readonly ranksLoadedSubtitle: string;
  readonly ranksLoadedPct?: number;
  readonly stepsLabel?: string;
  readonly stepsIcon?: string;
  readonly stepsValue: string;
  readonly stepsSubtitle: string;
}

export function summarizeWorkload(data: ProfilerSpanData): WorkloadHighlights {
  const wm = data.workloadMetrics;
  const fnNames = data.functions.map((f) => f.name);
  const opNames = data.operators.map((op) => op.name);
  const kernelNames = data.kernels.map((k) => k.name);
  const allNames = [...fnNames, ...opNames];

  const hasForward = allNames.some((n) => /\bforward\b/i.test(n));
  const hasPrefill = allNames.some((n) => /\bprefill\b/i.test(n));
  const hasDecode = allNames.some((n) => /\bdecode\b/i.test(n));
  const hasBackward =
    allNames.some((n) => /backward|autograd|\bbwd\b/i.test(n)) ||
    kernelNames.some((n) => /bw_|wgrad|dgrad|backward/i.test(n));
  const hasOptimizer = fnNames.some((n) =>
    /optimizer\.step|optimizer\.zero_grad|##\s*optimizer\s*##/i.test(n),
  );

  const hasInferenceWorkloadMetrics =
    wm !== undefined &&
    (wm.outputTokenThroughput !== null && wm.outputTokenThroughput !== undefined
      ? true
      : wm.inputTokenThroughput !== null &&
          wm.inputTokenThroughput !== undefined
        ? true
        : wm.totalTokenThroughput !== null &&
            wm.totalTokenThroughput !== undefined
          ? true
          : wm.requestThroughput !== null && wm.requestThroughput !== undefined
            ? true
            : wm.meanTtftMs !== null && wm.meanTtftMs !== undefined
              ? true
              : wm.meanTtitMs !== null && wm.meanTtitMs !== undefined);
  const hasTrainingWorkloadMetrics =
    wm !== undefined &&
    !hasInferenceWorkloadMetrics &&
    wm.samplesPerSecond !== null &&
    wm.samplesPerSecond !== undefined;

  const isTraining = wm
    ? hasTrainingWorkloadMetrics
    : hasBackward || hasOptimizer;
  const kind: 'Training' | 'Inference' = isTraining ? 'Training' : 'Inference';
  const kindIcon = isTraining ? 'model_training' : 'bolt';

  let parallelism: string | undefined;
  if (allNames.some((n) => /DistributedDataParallel|\bddp\b/i.test(n))) {
    parallelism = 'DDP';
  } else if (
    allNames.some((n) => /FullyShardedDataParallel|\bfsdp\b/i.test(n))
  ) {
    parallelism = 'FSDP';
  } else if (
    (data.context.worldSize ?? 0) > 1 ||
    data.context.ranks.length > 1
  ) {
    parallelism = 'Distributed';
  }

  let optimizer: string | undefined;
  for (const name of fnNames) {
    const match = name.match(/Optimizer\.(?:step|zero_grad)#([A-Za-z0-9_]+)\./);
    if (match) {
      optimizer = match[1];
      break;
    }
  }

  let stages: string;
  if (wm) {
    if (isTraining) {
      stages = 'Training benchmark';
    } else {
      const wmHasPrefill =
        (wm.inputTokens ?? 0) > 0 ||
        (wm.inputTokenThroughput ?? 0) > 0 ||
        (wm.meanTtftMs !== null && wm.meanTtftMs !== undefined);
      const wmHasDecode =
        (wm.outputTokens ?? 0) > 1 ||
        (wm.outputTokenThroughput ?? 0) > 0 ||
        (wm.meanTtitMs !== null && wm.meanTtitMs !== undefined);
      if (wmHasPrefill && wmHasDecode) {
        stages = 'Prefill & autoregressive decode';
      } else if (wmHasPrefill) {
        stages = 'Prompt prefill';
      } else if (wmHasDecode) {
        stages = 'Autoregressive decode';
      } else {
        stages = 'Inference benchmark';
      }
    }
  } else if (isTraining) {
    if (hasForward && hasBackward && hasOptimizer) {
      stages = 'Forward, backward & optimizer';
    } else if (hasBackward && hasOptimizer) {
      stages = 'Backward & optimizer';
    } else if (hasForward && hasBackward) {
      stages = 'Forward & backward';
    } else if (hasBackward) {
      stages = 'Backward pass';
    } else {
      stages = 'Optimizer step';
    }
  } else if (hasPrefill && hasDecode) {
    stages = 'Prefill & autoregressive decode';
  } else if (hasPrefill) {
    stages = 'Prompt prefill';
  } else if (hasDecode) {
    stages = 'Autoregressive decode';
  } else {
    stages = hasForward
      ? 'Forward pass only'
      : 'Operator execution (no backward pass)';
  }

  const engineLabel = formatWorkloadEngine(data.workloadMetrics?.engine);
  const batchLabel =
    wm?.batchSize !== null &&
    wm?.batchSize !== undefined &&
    Number.isFinite(wm.batchSize) &&
    wm.batchSize >= 1
      ? `bs=${Math.round(wm.batchSize)}`
      : undefined;
  const concurrencyLabel =
    wm?.maxConcurrency !== null &&
    wm?.maxConcurrency !== undefined &&
    Number.isFinite(wm.maxConcurrency) &&
    wm.maxConcurrency >= 1
      ? `C=${Math.round(wm.maxConcurrency)}`
      : undefined;
  const kindSubtitle = [
    engineLabel,
    parallelism,
    batchLabel,
    concurrencyLabel,
    optimizer,
    stages,
  ]
    .filter(Boolean)
    .join(' · ');

  const isHipSpan =
    data.acceleratorApis.some((a) => /hip|rocm/i.test(a)) ||
    (data.acceleratorDevices.length > 0 &&
      data.acceleratorDevices.every(
        (d) =>
          detectAcceleratorVendor(
            `${d.vendor ?? ''} ${d.name ?? ''}`.trim() || undefined,
          ).key === 'amd',
      ));
  let executionMode = 'Eager';
  if (
    allNames.some((n) =>
      /cudagraph|cuda_graph|cudaGraphLaunch|hipgraph|hip_graph|hipGraphLaunch/i.test(
        n,
      ),
    ) ||
    data.acceleratorDevices.some((d) => (d.cudaGraphs?.length ?? 0) > 0)
  ) {
    executionMode = isHipSpan ? 'HIP Graph' : 'CUDA Graph';
  } else if (
    allNames.some((n) =>
      /inductor|torch\.compile|Torch-Compiled|CompiledFunction|AOTAutograd/i.test(
        n,
      ),
    )
  ) {
    executionMode = 'torch.compile';
  } else if (allNames.some((n) => /TorchScript|jit::/i.test(n))) {
    executionMode = 'TorchScript';
  }

  const loadedRankCount =
    data.context.ranks.length > 0
      ? data.context.ranks.length
      : (data.span.members?.length ?? data.context.pids?.length ?? 1);
  const totalWorldSize =
    data.context.worldSize !== undefined
      ? Math.max(data.context.worldSize, loadedRankCount)
      : data.context.ranks.length > 0
        ? Math.max(
            data.context.ranks.length,
            Math.max(...data.context.ranks) + 1,
          )
        : undefined;

  const worldSizeValue =
    totalWorldSize !== undefined
      ? `${totalWorldSize.toLocaleString()} ${totalWorldSize === 1 ? 'rank' : 'ranks'}`
      : `${loadedRankCount.toLocaleString()} ${loadedRankCount === 1 ? 'process' : 'processes'}`;
  const worldSizeSubtitle = data.context.backend
    ? `${data.context.backend.toUpperCase()} backend · ${executionMode}`
    : totalWorldSize !== undefined
      ? `Distributed · ${executionMode}`
      : `Non-distributed · ${executionMode}`;

  let ranksLoadedValue: string;
  let ranksLoadedSubtitle: string;
  let ranksLoadedPct: number | undefined;
  if (totalWorldSize !== undefined) {
    ranksLoadedValue = `${loadedRankCount.toLocaleString()} of ${totalWorldSize.toLocaleString()}`;
    ranksLoadedPct = (loadedRankCount / totalWorldSize) * 100;
    const rankList =
      data.context.ranks.length === 1
        ? `Rank ${data.context.ranks[0]}`
        : data.context.ranks.length > 1
          ? `Ranks ${data.context.ranks.join(', ')}`
          : `${loadedRankCount.toLocaleString()} loaded`;
    ranksLoadedSubtitle = `${rankList} (${ranksLoadedPct.toFixed(0)}% of world)`;
  } else {
    ranksLoadedValue = loadedRankCount.toLocaleString();
    ranksLoadedSubtitle = 'No rank metadata recorded';
  }

  const stepCount = data.timing.markers.length;
  let stepsLabel = 'Profiled steps';
  let stepsIcon = 'format_list_numbered';
  let stepsValue: string;
  let stepsSubtitle: string;
  if (stepCount > 0) {
    stepsValue = `${stepCount.toLocaleString()} ${stepCount === 1 ? 'step' : 'steps'}`;
    const firstStep = data.timing.markers[0]!.stepNumber;
    const lastStep = data.timing.markers[stepCount - 1]!.stepNumber;
    const rangeLabel =
      stepCount === 1 ? `Step ${firstStep}` : `Steps ${firstStep}–${lastStep}`;
    stepsSubtitle =
      data.timing.mean !== undefined
        ? data.timing.intervals.length > 1 &&
          data.timing.p50 !== undefined &&
          data.timing.p99 !== undefined
          ? `${rangeLabel} · ${Duration.humanise(data.timing.mean)} mean · P50 ${Duration.humanise(data.timing.p50)} · P99 ${Duration.humanise(data.timing.p99)}`
          : `${rangeLabel} · ${Duration.humanise(data.timing.mean)} mean`
        : `${rangeLabel} · No full step interval`;
  } else if (data.functions.length > 0) {
    stepsLabel = 'Annotated regions';
    stepsIcon = 'segment';
    const totalFnCalls = data.functions.reduce((sum, f) => sum + f.count, 0);
    stepsValue = `${totalFnCalls.toLocaleString()} ${totalFnCalls === 1 ? 'call' : 'calls'}`;
    stepsSubtitle = `${data.functions.length.toLocaleString()} ${data.functions.length === 1 ? 'function' : 'functions'}`;
  } else if (data.operators.length > 0) {
    stepsLabel = 'Top operator';
    stepsIcon = 'functions';
    const topOp = data.operators[0]!;
    stepsValue = topOp.name;
    stepsSubtitle = `${topOp.count.toLocaleString()} ${topOp.count === 1 ? 'call' : 'calls'} · ${Duration.humanise(topOp.self)} self`;
  } else {
    stepsLabel = 'Top operator';
    stepsIcon = 'functions';
    stepsValue = 'None';
    stepsSubtitle = 'No operator calls recorded';
  }

  return {
    kind,
    kindIcon,
    kindSubtitle,
    worldSizeValue,
    worldSizeSubtitle,
    ranksLoadedValue,
    ranksLoadedSubtitle,
    ranksLoadedPct,
    stepsLabel,
    stepsIcon,
    stepsValue,
    stepsSubtitle,
  };
}

function renderWorkloadHighlights(
  data: ProfilerSpanData,
  baseline?: ProfilerSpanData,
): m.Children {
  const h = summarizeWorkload(data);
  const benchmarkOnly = isWorkloadOnlySpan(data);
  const workloadItems = buildWorkloadHighlightItems(
    data,
    baseline,
    benchmarkOnly ? 7 : 4,
  );
  const stepMeanDelta =
    data.timing.mean !== undefined && baseline?.timing.mean !== undefined
      ? formatDurationDelta(
          data.timing.mean,
          baseline.timing.mean,
          'lower_is_better',
        )
      : undefined;
  return m(
    'dl.pf-pytorch-workload__highlights',
    highlightBox('Workload', h.kind, h.kindIcon, h.kindSubtitle),
    ...workloadItems.map((item) =>
      highlightBox(
        item.label,
        item.value,
        item.icon,
        item.subtitle,
        undefined,
        item.delta,
        item.deltaTone,
      ),
    ),
    !benchmarkOnly && [
      highlightBox(
        'World size',
        h.worldSizeValue,
        'public',
        h.worldSizeSubtitle,
      ),
      highlightBox(
        'Ranks loaded',
        h.ranksLoadedValue,
        'hub',
        h.ranksLoadedSubtitle,
        h.ranksLoadedPct,
      ),
      highlightBox(
        h.stepsLabel ?? 'Profiled steps',
        h.stepsValue,
        h.stepsIcon ?? 'format_list_numbered',
        stepMeanDelta
          ? [h.stepsSubtitle, renderMetricDelta(stepMeanDelta, undefined, true)]
          : h.stepsSubtitle,
      ),
    ],
  );
}

function highlightBox(
  label: string,
  value: string,
  icon: string,
  subtitle: m.Children,
  pct?: number,
  delta?: MetricDelta | string,
  deltaTone?: MetricDeltaTone,
): m.Children {
  const clamped =
    pct !== undefined && Number.isFinite(pct)
      ? Math.max(0, Math.min(100, pct))
      : undefined;
  return m(
    'div.pf-pytorch-highlight-box',
    m('dt', m(Icon, {icon}), m('span', label)),
    m(
      'dd',
      m(
        '.pf-pytorch-metric-box__headline',
        m('span.pf-pytorch-metric-box__value', value),
        renderMetricDelta(delta, deltaTone),
      ),
      m(
        '.pf-pytorch-cellbar.pf-pytorch-cellbar--stacked.pf-pytorch-metric-box__bar',
        clamped !== undefined && typeof subtitle === 'string'
          ? {
              'role': 'img',
              'aria-label': subtitle,
            }
          : {},
        m('span.pf-pytorch-metric-box__sub', subtitle),
        clamped !== undefined &&
          m(
            '.pf-pytorch-cellbar__track',
            m('.pf-pytorch-cellbar__fill', {
              style: {width: `${clamped.toFixed(1)}%`},
            }),
          ),
      ),
    ),
  );
}

function formatStepDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0 ms';
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
  if (ms >= 10) return `${Math.round(ms)} ms`;
  return `${ms.toFixed(1)} ms`;
}

function formatMemoryBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1e12) return `${(bytes / 1e12).toFixed(2)} TB`;
  if (bytes >= 100e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  if (bytes >= 1e3) return `${(bytes / 1e3).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

function formatBandwidthGBps(gbps: number): string {
  if (!Number.isFinite(gbps) || gbps <= 0) return 'N/A';
  if (gbps >= 100) {
    return `${gbps.toLocaleString(undefined, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    })} GB/s`;
  }
  if (gbps >= 1) return `${gbps.toFixed(1)} GB/s`;
  return `${(gbps * 1000).toFixed(1)} MB/s`;
}

function formatCountDelta(cur: number, base?: number): string | undefined {
  if (base === undefined || !Number.isFinite(cur) || !Number.isFinite(base)) {
    return undefined;
  }
  const diff = cur - base;
  const sign = diff >= 0 ? '+' : '';
  const pct =
    base === 0
      ? diff === 0
        ? '+0%'
        : `${sign}inf%`
      : `${sign}${((diff / base) * 100).toFixed(1)}%`;
  return `(${sign}${diff.toLocaleString()}) (${pct})`;
}

function formatDurationDelta(
  cur: bigint,
  base?: bigint,
  polarity: MetricPolarity = 'neutral',
): MetricDelta | undefined {
  if (base === undefined) return undefined;
  const diff = cur - base;
  const absDiff = diff < 0n ? -diff : diff;
  const diffStr =
    diff === 0n
      ? '+0s'
      : `${diff > 0n ? '+' : '-'}${Duration.humanise(absDiff)}`;
  const pctSign = diff >= 0n ? '+' : '';
  const pct =
    base === 0n
      ? diff === 0n
        ? '+0%'
        : `${pctSign}inf%`
      : `${pctSign}${((Number(diff) / Number(base)) * 100).toFixed(1)}%`;
  return {
    text: `(${diffStr}) (${pct})`,
    tone: classifyMetricDelta(Number(cur), Number(base), polarity),
  };
}

function formatPctDelta(
  cur?: number | null,
  base?: number | null,
  polarity: MetricPolarity = 'neutral',
): MetricDelta | undefined {
  if (
    cur === null ||
    cur === undefined ||
    base === null ||
    base === undefined ||
    !Number.isFinite(cur) ||
    !Number.isFinite(base)
  ) {
    return undefined;
  }
  const diff = cur - base;
  const sign = diff >= 0 ? '+' : '';
  const pct =
    base === 0
      ? diff === 0
        ? '+0%'
        : `${sign}inf%`
      : `${sign}${((diff / base) * 100).toFixed(1)}%`;
  return {
    text: `(${sign}${diff.toFixed(1)}%) (${pct})`,
    tone: classifyMetricDelta(cur, base, polarity),
  };
}

function formatBytesDelta(cur: number, base?: number): string | undefined {
  if (
    base === undefined ||
    !Number.isFinite(cur) ||
    !Number.isFinite(base) ||
    cur <= 0 ||
    base <= 0
  ) {
    return undefined;
  }
  const diff = cur - base;
  const diffStr =
    diff === 0
      ? '+0 B'
      : `${diff > 0 ? '+' : '-'}${formatMemoryBytes(Math.abs(diff))}`;
  const pctSign = diff >= 0 ? '+' : '';
  const pct = `${pctSign}${((diff / base) * 100).toFixed(1)}%`;
  return `(${diffStr}) (${pct})`;
}

function formatBandwidthDelta(
  cur?: number,
  base?: number,
  polarity: MetricPolarity = 'neutral',
): MetricDelta | undefined {
  if (
    cur === undefined ||
    base === undefined ||
    !Number.isFinite(cur) ||
    !Number.isFinite(base) ||
    cur <= 0 ||
    base <= 0
  ) {
    return undefined;
  }
  const diff = cur - base;
  const diffStr =
    diff === 0
      ? '+0.0 GB/s'
      : `${diff > 0 ? '+' : '-'}${formatBandwidthGBps(Math.abs(diff))}`;
  const pctSign = diff >= 0 ? '+' : '';
  const pct = `${pctSign}${((diff / base) * 100).toFixed(1)}%`;
  return {
    text: `(${diffStr}) (${pct})`,
    tone: classifyMetricDelta(cur, base, polarity),
  };
}

function renderSummaryAcceleratorsCard(
  trace: Trace,
  data: ProfilerSpanData,
  baseline?: ProfilerSpanData,
): m.Children {
  const accelerators = uniqueAccelerators(data);
  const busy =
    data.deviceBusyTime ??
    (data.kernelTime > data.span.duration
      ? data.span.duration
      : data.kernelTime);
  const spanDur = Number(data.span.duration);
  const busyPct = spanDur > 0 ? (Number(busy) / spanDur) * 100 : 0;
  const hasUtil =
    data.deviceUtilizationPct !== null &&
    data.deviceUtilizationPct !== undefined;
  const hasMemUtil =
    data.memoryUtilizationPct !== null &&
    data.memoryUtilizationPct !== undefined;
  const hbmBytes = data.hbmBytes ?? 0;
  const transferBytes = data.memoryTransferBytes ?? 0;
  const transferCount = data.memoryTransferCount ?? 0;
  const transferTime = data.memoryTransferTime ?? 0n;
  const trafficBytes = hbmBytes > 0 ? hbmBytes : transferBytes;
  const bwDurationNs =
    hbmBytes > 0
      ? Number(data.kernelTime > 0n ? data.kernelTime : busy)
      : Number(transferTime);
  const bandwidthGBps =
    trafficBytes > 0 && bwDurationNs > 0
      ? trafficBytes / 1e9 / (bwDurationNs / 1e9)
      : undefined;

  const baseBusy = baseline
    ? (baseline.deviceBusyTime ??
      (baseline.kernelTime > baseline.span.duration
        ? baseline.span.duration
        : baseline.kernelTime))
    : undefined;
  const baseSpanDur = baseline ? Number(baseline.span.duration) : 0;
  const baseBusyPct =
    baseBusy !== undefined && baseSpanDur > 0
      ? (Number(baseBusy) / baseSpanDur) * 100
      : undefined;
  const baseHbmBytes = baseline?.hbmBytes ?? 0;
  const baseTransferBytes = baseline?.memoryTransferBytes ?? 0;
  const baseTransferTime = baseline?.memoryTransferTime ?? 0n;
  const baseTrafficBytes = baseHbmBytes > 0 ? baseHbmBytes : baseTransferBytes;
  const baseBwDurationNs =
    baseHbmBytes > 0
      ? Number(
          (baseline?.kernelTime ?? 0n) > 0n
            ? baseline!.kernelTime
            : (baseBusy ?? 0n),
        )
      : Number(baseTransferTime);
  const baseBandwidthGBps =
    baseTrafficBytes > 0 && baseBwDurationNs > 0
      ? baseTrafficBytes / 1e9 / (baseBwDurationNs / 1e9)
      : undefined;

  return m(
    Card,
    {className: 'pf-pytorch-workload pf-pytorch-summary-accelerators'},
    m(
      'header.pf-pytorch-overview__card-heading',
      m('h2', 'How well was this workload accelerated?'),
      m(Button, {
        label: 'Explore accelerator',
        icon: 'arrow_forward',
        onclick: () => navigate(trace, '/pytorch/accelerator'),
      }),
    ),
    accelerators.length > 0 &&
      m(
        '.pf-pytorch-accelerator-list',
        accelerators.map((acc) =>
          m(
            '.pf-pytorch-accelerator-chip',
            {key: acc.label},
            renderAcceleratorVendorIcon(acc.vendor),
            m(
              'span.pf-pytorch-accelerator-chip__name',
              acc.apiLabel ? `${acc.apiLabel} · ${acc.label}` : acc.label,
            ),
            acc.count > 1 &&
              m('span.pf-pytorch-accelerator-chip__count', `×${acc.count}`),
          ),
        ),
      ),
    m(
      'dl.pf-pytorch-workload__metrics.pf-pytorch-workload__metrics--accelerator',
      metricBox(
        'Accelerator busy',
        `${busyPct.toFixed(1)}%`,
        undefined,
        busyPct,
        formatPctDelta(busyPct, baseBusyPct),
        baseBusyPct,
      ),
      metricBox(
        'Queue occupancy',
        `${busyPct.toFixed(1)}%`,
        undefined,
        busyPct,
        formatPctDelta(busyPct, baseBusyPct, 'higher_is_better'),
        baseBusyPct,
      ),
      metricBox(
        'Kernel launches',
        data.kernelCount.toLocaleString(),
        undefined,
        undefined,
        formatCountDelta(data.kernelCount, baseline?.kernelCount),
      ),
      metricBox(
        'Compute utilization',
        hasUtil ? `${data.deviceUtilizationPct!.toFixed(1)}%` : 'N/A',
        undefined,
        hasUtil ? data.deviceUtilizationPct! : undefined,
        formatPctDelta(
          data.deviceUtilizationPct,
          baseline?.deviceUtilizationPct,
          'higher_is_better',
        ),
        baseline?.deviceUtilizationPct ?? undefined,
      ),
      metricBox(
        'Memory traffic',
        trafficBytes > 0 ? formatMemoryBytes(trafficBytes) : 'N/A',
        undefined,
        undefined,
        baseline ? formatBytesDelta(trafficBytes, baseTrafficBytes) : undefined,
      ),
      metricBox(
        'Memory bandwidth',
        bandwidthGBps !== undefined
          ? formatBandwidthGBps(bandwidthGBps)
          : 'N/A',
        undefined,
        undefined,
        formatBandwidthDelta(
          bandwidthGBps,
          baseBandwidthGBps,
          'higher_is_better',
        ),
      ),
      metricBox(
        'Memory transfers',
        transferCount.toLocaleString(),
        undefined,
        undefined,
        formatCountDelta(transferCount, baseline?.memoryTransferCount),
      ),
      metricBox(
        'Memory utilization',
        hasMemUtil ? `${data.memoryUtilizationPct!.toFixed(1)}%` : 'N/A',
        undefined,
        hasMemUtil ? data.memoryUtilizationPct! : undefined,
        formatPctDelta(
          data.memoryUtilizationPct,
          baseline?.memoryUtilizationPct,
          'higher_is_better',
        ),
        baseline?.memoryUtilizationPct ?? undefined,
      ),
    ),
    data.peakMemoryBytes !== null &&
      data.peakMemoryBytes !== undefined &&
      data.peakMemoryBytes > 0 &&
      m(
        'dl.pf-pytorch-context',
        metric('Peak device memory', formatMemoryBytes(data.peakMemoryBytes)),
      ),
  );
}

function metric(label: string, value: string): m.Children {
  return m('div', m('dt', label), m('dd', value));
}

function metricBox(
  label: string,
  value: string,
  subtitle?: string,
  pct?: number,
  delta?: MetricDelta | string,
  baselinePct?: number,
): m.Children {
  const clamped =
    pct !== undefined && Number.isFinite(pct)
      ? Math.max(0, Math.min(100, pct))
      : undefined;
  const clampedBaseline =
    baselinePct !== undefined && Number.isFinite(baselinePct)
      ? Math.max(0, Math.min(100, baselinePct))
      : undefined;
  return m(
    'div',
    m('dt', label),
    m(
      'dd',
      m(
        '.pf-pytorch-metric-box__headline',
        m('span.pf-pytorch-metric-box__value', value),
        renderMetricDelta(delta),
      ),
      (subtitle !== undefined ||
        clamped !== undefined ||
        clampedBaseline !== undefined) &&
        m(
          '.pf-pytorch-cellbar.pf-pytorch-cellbar--stacked.pf-pytorch-metric-box__bar',
          clamped !== undefined
            ? {
                'role': 'img',
                'aria-label': subtitle ?? `${clamped.toFixed(1)}%`,
              }
            : {},
          subtitle && m('span.pf-pytorch-metric-box__sub', subtitle),
          clamped !== undefined &&
            m(
              '.pf-pytorch-cellbar__track',
              m('.pf-pytorch-cellbar__fill', {
                style: {width: `${clamped.toFixed(1)}%`},
              }),
            ),
          clampedBaseline !== undefined &&
            m(
              '.pf-pytorch-cellbar__track',
              m(
                '.pf-pytorch-cellbar__fill.pf-pytorch-cellbar__fill--baseline',
                {
                  style: {width: `${clampedBaseline.toFixed(1)}%`},
                },
              ),
            ),
        ),
    ),
  );
}
