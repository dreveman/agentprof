// SPDX-License-Identifier: Apache-2.0

import m from 'mithril';
import {Button, ButtonVariant} from '../../widgets/button';
import PyTorchProfilerPlugin, {pendingProfilerSpanSteps, preloadProfilerSpan, PyTorchOverview, type ProfilerSpan} from '../org.pytorch.PyTorchProfiler';
import {spanAcceleratorPresentation} from '../org.pytorch.PyTorchProfiler/views';
import {Tabs} from '../../widgets/tabs';
import {Icon} from '../../widgets/icon';
import {renderProfileLoadProgress, renderProfileLoadTimings, type ProfileLoadStep} from '../org.pytorch.PyTorchProfiler/profile_load_progress';
import {isIPhone} from '../../core/embedder/agentprof_open_trace';
import {isFlag, isId, isOneOf, viewState} from '../../core/embedder/agentprof_view_state';
import {Menu, MenuItem} from '../../widgets/menu';
import {Popup, PopupPosition} from '../../widgets/popup';
import {
  closeSecondaryPane,
  isOverviewCollapsed,
  isSplitSecondaryEnabled,
  isWideSplitViewport,
  navigate,
  overviewSubpage,
  saveLayout,
  setOverviewCollapsed,
  traceHost,
} from './navigation';
import type {Trace} from '../../public/trace';
import {
  PROFILES_QUERY,
  overviewQueryFor,
  turnEventsQuery,
  turnInferenceQuery,
  LINKED_SPANS_QUERY,
  inferenceStepsQuery,
  inferenceStagesQuery,
  inferenceWindowQuery,
  INFERENCE_PAGE_SIZE,
  turnsPageQuery,
} from './overview_queries';
import {OverviewLoader, type OverviewTab} from './overview_loader';
import {CustomTabView} from './custom_tab_view';
import {
  getCustomTabStore,
  isCustomTabKey,
  setOverviewActiveContext,
  type CustomTabState,
} from './custom_tabs';
import {modelDisplayName} from './model_display';
import type {DeltaMode} from './baseline';
import {harnessIcons, profileDisplayLabel, sessionLabels} from './profile_cells';
import {duration, number, value, type Row} from './profile_format';
import {ProfileViews, type ProfileData} from './profile_views';
import {addInference} from './turn_inference';
import {loadedTurns, TurnsView} from './turns_view';
import {InferenceAnalysis} from './inference_analysis';
import './overview.scss';

type Tab = OverviewTab;
interface LinkedSpan {root: number; span: ProfilerSpan; coverage: Row}
interface Attrs {trace: Trace; loadTurns: () => Promise<unknown>; subpage?: string}

const SUBPAGE_TABS: Readonly<Record<string, Tab>> = {
  '/summary': 'Summary',
  '/turns': 'Turns',
  '/tools': 'Tools',
  '/context': 'Context',
  '/sessions': 'Sessions',
  '/system': 'System',
  '/inference': 'Inference',
};

function tabFromSubpage(subpage?: string): Tab | undefined {
  if (subpage?.startsWith('/inference/')) return 'Inference';
  return subpage ? SUBPAGE_TABS[subpage.toLowerCase()] : undefined;
}

function customTabKeyFromSubpage(subpage?: string): string | undefined {
  if (!subpage) return undefined;
  const key = subpage.startsWith('/') ? subpage.slice(1) : subpage;
  return isCustomTabKey(key) ? key : undefined;
}

/** One profile in the Profile dropdown: harness icon, profile index +
 * label/excerpt, any session labels, model, subagent count, and duration. */
function profilePickerOption(row: Row, index: number): {description: string; content: m.Children} {
  const name = profileDisplayLabel(row);
  const labels = sessionLabels(row);
  const model = modelDisplayName(value(row.model));
  const subagents = number(row.subagents);
  const label = `Profile ${index + 1} · ${name}`;
  const details = [
    ...labels,
    subagents > 0 ? `${subagents} subagent${subagents === 1 ? '' : 's'}` : undefined,
    duration(row.duration_ms),
  ].filter(Boolean).join(' · ');
  const description = [value(row.harness), label, model, details]
    .filter(part => part && part !== 'Not recorded').join(' · ');
  return {
    description,
    content: m('span.ap-profile-option', harnessIcons(row.harness),
      m('span.ap-profile-option-text', label,
        model !== 'Not recorded' && [' · ', m('span.ap-profile-option-model', model)],
        details && [' · ', m('span.ap-profile-option-details', details)])),
  };
}

// What the overview shows, apart from its tab, which is in the route.
function savedSelection(trace: Trace) {
  const state = viewState(traceHost(trace), 'agentprof.overview');
  return {
    profile: state.optional('profile', isId),
    baseline: state.optional('baseline', isId),
    deltas: state.value<DeltaMode>('deltas', isOneOf('both', 'percent', 'off'), 'both'),
    // The profiling window and the model response in the Inference tab.
    span: state.optional('span', isId),
    response: state.optional('response', isId),
    timings: state.value('timings', isFlag, false),
  };
}

export class Overview implements m.ClassComponent<Attrs> {
  private tab: Tab = 'Summary';
  private customTabKey: string | undefined;
  private lastSubpage: string | undefined;
  private trace?: Trace;
  private loadTurns?: () => Promise<unknown>;
  private disposed = false;
  private profiles?: Row[];
  private readonly detailRows = new Map<string, Promise<Row[]>>();
  private readonly preparedProfiles = new Map<number | undefined, {steps: ProfileLoadStep[]; totalMs: number}>();
  private loading = true;
  private loadGeneration = 0;
  private loadStartedAt = 0;
  private totalLoadMs?: number;
  private progressTimer?: ReturnType<typeof setInterval>;
  private loadSteps: ProfileLoadStep[] = [];
  private linkedReady: Promise<unknown> = Promise.resolve();
  private readonly linkedSpans: LinkedSpan[] = [];
  private profilesError?: string;
  private profilePickerOpen = false;
  private profilePickerTrigger?: HTMLButtonElement;
  private data: ProfileData = {};
  private readonly profileCaches = new Map<number | 'all', {loader: OverviewLoader<Row>; data: ProfileData}>();
  private views!: ProfileViews;
  private loader?: OverviewLoader<Row>;
  private saved!: ReturnType<typeof savedSelection>;

  private get selectedProfileId() {return this.saved.profile.get();}
  private set selectedProfileId(id: number | undefined) {this.saved.profile.set(id);}
  private get baselineCaptureId() {return this.saved.baseline.get();}
  private set baselineCaptureId(id: number | undefined) {this.saved.baseline.set(id);}
  private get deltaMode() {return this.saved.deltas.get();}
  private set deltaMode(mode: DeltaMode) {this.saved.deltas.set(mode);}
  private get selectedSpanId() {return this.saved.span.get();}
  private set selectedSpanId(id: number | undefined) {this.saved.span.set(id);}
  private get inferenceMessageId() {return this.saved.response.get();}
  private set inferenceMessageId(id: number | undefined) {this.saved.response.set(id);}

  oninit({attrs}: m.Vnode<Attrs>) {
    this.trace = attrs.trace;
    this.loadTurns = attrs.loadTurns;
    this.saved = savedSelection(attrs.trace);
    this.views = new ProfileViews(traceHost(attrs.trace), {
      openTab: tab => this.selectTab(tab),
      setBaseline: id => {this.baselineCaptureId = id;},
      retryTurns: () => this.loader?.retryTurns(),
    });
    const spans = attrs.trace.plugins.getPlugin(PyTorchProfilerPlugin).spans;
    this.loadStartedAt = performance.now();
    this.loadSteps = [{
      id: 'discover', label: 'Agent profiles & linked inference',
      detail: 'Finding agent captures and matching their requests to profiler recordings',
      status: 'running', startedAtMs: this.loadStartedAt,
    }];
    if (spans.length) {
      this.linkedReady = this.readRows(LINKED_SPANS_QUERY).then(rows => {
        if (this.disposed) return;
        for (const coverage of rows) {
          const span = spans.find(candidate => candidate.id === number(coverage.span_id));
          if (span) this.linkedSpans.push({root: number(coverage.root_capture_id), span, coverage});
        }
      }).catch(() => {
        // Optional inference data must not block the agent profile.
      });
    }
    const initialSubpage = overviewSubpage(attrs.trace, attrs.subpage);
    this.lastSubpage = initialSubpage;
    const initial = tabFromSubpage(initialSubpage);
    if (initial !== undefined) this.tab = initial;
    const initialCustom = customTabKeyFromSubpage(initialSubpage);
    if (initialCustom !== undefined) this.customTabKey = initialCustom;
    this.progressTimer = setInterval(() => {if (this.loading) m.redraw();}, 100);
    void this.readRows(PROFILES_QUERY).then(async (rows) => {
      await this.linkedReady;
      if (this.disposed) return;
      this.profiles = rows;
      const has = (id: number | undefined) => rows.some(row => number(row.capture_id) === id);
      if (!has(this.baselineCaptureId)) this.baselineCaptureId = undefined;
      const firstProfile = has(this.selectedProfileId)
        ? rows.find(row => number(row.capture_id) === this.selectedProfileId) : rows[0];
      this.loadSteps[0] = {...this.loadSteps[0]!, status: 'done', durationMs: performance.now() - this.loadStartedAt};
      this.selectProfile(firstProfile !== undefined ? number(firstProfile.capture_id) : undefined);
      m.redraw();
    }).catch((error) => {
      if (this.disposed) return;
      this.profilesError = String(error);
      this.profiles = [];
      this.loadSteps[0] = {...this.loadSteps[0]!, status: 'failed', durationMs: performance.now() - this.loadStartedAt};
      this.selectProfile(undefined);
      m.redraw();
    });
  }

  onremove() {
    this.disposed = true;
    clearInterval(this.progressTimer);
    for (const entry of this.profileCaches.values()) entry.loader.dispose();
    this.profileCaches.clear();
    this.detailRows.clear();
  }

  private async readRows(sql: string): Promise<Row[]> {
    const result = await this.trace!.engine.query(sql);
    const rows: Row[] = [];
    for (const it = result.iter({}); it.valid(); it.next()) {
      rows.push(Object.fromEntries(result.columns().map(c => [c, it.get(c)])));
    }
    return rows;
  }

  private readDetails(sql: string): Promise<Row[]> {
    let task = this.detailRows.get(sql);
    if (!task) {
      task = this.readRows(sql).catch(error => {
        this.detailRows.delete(sql);
        throw error;
      });
      this.detailRows.set(sql, task);
    }
    return task;
  }

  private async warmStages(rows: Row[]) {
    const ids = new Set(rows.filter(row => row.step_id != null).map(row => number(row.step_id)));
    await Promise.allSettled([...ids].map(id => this.readDetails(inferenceStagesQuery(id))));
  }

  private async prepareProfile(profileId: number | undefined, loader: OverviewLoader<Row>) {
    const generation = ++this.loadGeneration;
    const prepared = this.preparedProfiles.get(profileId);
    this.loading = prepared === undefined;
    if (prepared) {
      this.loadSteps = prepared.steps;
      this.totalLoadMs = prepared.totalMs;
      return;
    }
    const current = () => !this.disposed && generation === this.loadGeneration;
    const spans = this.linkedSpans.filter(item => item.root === profileId);
    const pending = (id: string, label: string, detail: string): ProfileLoadStep =>
      ({id, label, detail, status: 'pending'});
    const recordings = spans.map(({span}, index) => {
      // Recordings share step names, so say which one a step belongs to.
      const recording = spans.length > 1 ? `Recording ${index + 1} of ${spans.length} · ` : '';
      const scoped = (steps: ReadonlyArray<ProfileLoadStep>) => steps.map(step =>
        ({...step, id: `${step.id}-${span.id}`, detail: recording + step.detail}));
      const [batches, stages] = scoped([
        pending('batches', 'Linked batches & stage totals', 'Finding recorded batches for matching requests in this profile'),
        pending('stages', 'Linked inference steps', 'Loading stage and kernel details for the first page of steps'),
      ]);
      return {span, scoped, batches: batches!, stages: stages!};
    });
    this.loadSteps.push(
      pending('overview', 'Agent overview', 'Loading Summary, Turns, Tools, Context and Sessions'),
      pending('turns', 'Agent turn timelines', 'Collecting events and request matches for the first page of turns'),
      // List the profiler's own steps, as when its recording is opened alone.
      ...recordings.flatMap(({scoped, batches, stages}) => [batches, ...scoped(pendingProfilerSpanSteps()), stages]),
      ...(recordings.length ? [pending('responses', 'Model response steps',
        'Loading prefill, decode, and stage details for linked model responses')] : []));

    const update = (steps: ReadonlyArray<ProfileLoadStep>) => {
      if (!current()) return;
      const byId = new Map(steps.map(step => [step.id, step]));
      this.loadSteps = this.loadSteps.map(step => byId.get(step.id) ?? step);
      m.redraw();
    };
    // Runs one step. Resolves with its row count, if it has one to show.
    const phase = async (id: string, run: () => Promise<number | void>) => {
      const step = this.loadSteps.find(candidate => candidate.id === id);
      if (!current() || !step) return;
      const startedAtMs = performance.now();
      update([{...step, status: 'running', startedAtMs}]);
      const finish = (status: 'done' | 'failed', rows?: number) =>
        update([{...step, status, rows, durationMs: performance.now() - startedAtMs}]);
      try {
        finish('done', await run() ?? undefined);
      } catch (error) {
        finish('failed');
        throw error;
      }
    };

    try {
      await phase('overview', () => loader.preload());
      await phase('turns', async () => {
        const rows = loader.data.turns?.rows ?? [];
        // Bound queued work so a profile switch doesn't monopolize the engine.
        for (let i = 0; current() && i < rows.length; i += 16) {
          await Promise.all(rows.slice(i, i + 16).map(row => loader.openTurn(number(row.prompt_id))));
        }
        // Turns that were loaded when the UI state was saved.
        const wanted = Math.min(loadedTurns(traceHost(this.trace!)).get(), number(rows[0]?.total_turns));
        for (let loaded = rows.length; current() && loaded < wanted;) {
          await loader.moreTurns();
          const now = loader.data.turns?.rows?.length ?? 0;
          if (now <= loaded) break;
          loaded = now;
        }
      });
      if (profileId !== undefined) {
        for (const {span, scoped, batches, stages} of recordings) {
          if (!current()) return;
          // Optional inference data must not block the agent profile. The engine
          // runs one query at a time, so load in the order the steps are listed.
          let windowRows: Row[] = [];
          await phase(batches.id, async () => {
            windowRows = await this.readDetails(inferenceWindowQuery(profileId, span.id));
            return windowRows.length;
          }).catch(() => {});
          if (!current()) return;
          await preloadProfilerSpan(this.trace!, span, steps => update(scoped(steps))).catch(() => {});
          await phase(stages.id, async () => {
            const ids = new Set<number>();
            await this.warmStages(windowRows.filter(row => {
              const id = number(row.step_id);
              if (ids.has(id) || ids.size >= INFERENCE_PAGE_SIZE) return false;
              ids.add(id);
              return true;
            }));
          });
        }
        if (recordings.length) await phase('responses', async () => {
          for (const detail of loader.turnDetails.values()) {
            if (!current()) return;
            for (const row of detail.rows ?? []) {
              if (!current()) return;
              if (row.inference_steps == null) continue;
              const steps = await this.readDetails(inferenceStepsQuery(number(row.id), 0)).catch(() => []);
              if (current()) await this.warmStages(steps);
            }
          }
        });
      }
    } catch (error) {
      if (current()) {
        this.profilesError = String(error);
        this.loadSteps = this.loadSteps.map(step => step.status === 'pending' ? {...step, status: 'skipped'} : step);
      }
    } finally {
      if (current()) {
        this.totalLoadMs = performance.now() - this.loadStartedAt;
        this.preparedProfiles.set(profileId, {steps: this.loadSteps, totalMs: this.totalLoadMs});
        this.loading = false;
        m.redraw();
      }
    }
  }

  private renderLoadProgress(): m.Children {
    const discovering = this.loadSteps[0]?.id === 'discover' && this.loadSteps[0].status === 'running';
    const unfinished = this.loadSteps.filter(step => step.status === 'running' || step.status === 'pending');
    // Between two steps, show the one that is about to run.
    const active = unfinished.find(step => step.status === 'running') ?? unfinished[0];
    return m('.ap-content.ap-loading-profile', renderProfileLoadProgress({
      title: discovering ? 'Loading profiles…' : 'Loading profile…',
      className: 'ap-card',
      elapsedMs: performance.now() - this.loadStartedAt,
      active,
      steps: discovering ? undefined : this.loadSteps,
      position: discovering || !active ? undefined : {
        current: this.loadSteps.indexOf(active) + 1,
        completed: this.loadSteps.length - unfinished.length,
        total: this.loadSteps.length,
      },
    }));
  }

  private ensureProfileCache(profileId: number | undefined): {loader: OverviewLoader<Row>; data: ProfileData} {
    const cacheKey: number | 'all' = profileId ?? 'all';
    let entry = this.profileCaches.get(cacheKey);
    if (entry === undefined) {
      const data: ProfileData = {};
      const ensureTurns = this.loadTurns!;
      const loader: OverviewLoader<Row> = new OverviewLoader<Row>(async key => {
        if (key === 'turns' || key === 'turn_unassigned' || key === 'system_turns') await ensureTurns();
        return this.readRows(overviewQueryFor(key, profileId));
      }, () => {if (!this.loading) m.redraw();}, data, {
        details: async id => {
          await ensureTurns();
          const events = await this.readRows(turnEventsQuery(id));
          if (!number(events[0]?.has_inference)) return events;
          // Keep turn navigation available even if optional server data fails.
          const matches = await this.readRows(turnInferenceQuery(id)).catch(() => []);
          const byResponse = new Map(matches.map(row => [number(row.message_id), row]));
          for (const event of events) {
            const match = byResponse.get(number(event.id));
            if (!match) continue;
            addInference(event, match, id => this.linkedSpans.filter(({span}) => span.id === id)
              .flatMap(({span}) => span.acceleratorLabels ?? []));
          }
          return events;
        },
        page: async offset => {
          await ensureTurns();
          const rows = await this.readRows(turnsPageQuery(offset, profileId));
          for (let i = 0; !this.disposed && i < rows.length; i += 16) {
            await Promise.all(rows.slice(i, i + 16).map(row => loader.openTurn(number(row.prompt_id))));
          }
          return rows;
        },
      });
      entry = {loader, data};
      this.profileCaches.set(cacheKey, entry);
    }
    return entry;
  }

  private baselineCacheData(): ProfileData | undefined {
    if (this.baselineCaptureId === undefined || this.baselineCaptureId === this.selectedProfileId) {
      return undefined;
    }
    const entry = this.ensureProfileCache(this.baselineCaptureId);
    if (this.tab === 'Summary' || this.tab === 'Turns' || this.tab === 'Tools' || this.tab === 'Context') {
      entry.loader.open(this.tab);
    }
    return entry.data;
  }

  private selectProfile(profileId: number | undefined): void {
    if (this.selectedProfileId !== profileId) {
      if (this.selectedProfileId !== undefined && this.tab === 'Inference' &&
          !this.linkedSpans.some(item => item.root === profileId)) {
        this.selectTab('Summary');
      }
      this.selectedSpanId = undefined;
      this.inferenceMessageId = undefined;
      this.views.reset();
    }
    this.selectedProfileId = profileId;
    const entry = this.ensureProfileCache(profileId);
    this.loader = entry.loader;
    this.data = entry.data;
    if (this.loadGeneration > 0) {
      this.loadSteps = [];
      this.totalLoadMs = undefined;
      this.loadStartedAt = performance.now();
    }
    void this.prepareProfile(profileId, entry.loader);
  }

  private selectInference(key = 'summary', spanId?: number, messageId?: number) {
    if (!this.trace) return;
    if (spanId !== undefined) this.selectedSpanId = spanId;
    this.inferenceMessageId = messageId;
    this.tab = 'Inference';
    this.customTabKey = undefined;
    navigate(this.trace, key === 'summary' ? '/agentprof/inference' : '/agentprof/inference/' + key);
  }

  private selectTab(tab: Tab) {
    const changed = this.tab !== tab || this.customTabKey !== undefined;
    if (tab !== 'Inference') this.inferenceMessageId = undefined;
    this.tab = tab;
    this.customTabKey = undefined;
    this.loader?.open(tab);
    if (this.trace && changed) {
      navigate(this.trace, `/agentprof/${tab.toLowerCase()}`);
    }
  }

  private selectCustomTab(key: string): void {
    if (this.trace === undefined) return;
    if (getCustomTabStore(this.trace).getTabByKey(key) === undefined) return;
    this.customTabKey = key;
    navigate(this.trace, `/agentprof/${key}`);
  }

  private closeCustomTab(trace: Trace, tab: CustomTabState): void {
    getCustomTabStore(trace).removeTab(tab.id);
    if (this.customTabKey === tab.key) {
      this.customTabKey = undefined;
      this.tab = 'Summary';
      this.loader?.open('Summary');
      navigate(trace, '/agentprof/summary');
    }
  }

  private baselineBar(): m.Children {
    if (this.baselineCaptureId === undefined) return undefined;
    const row = this.views.baselineRowFor(this.data.runs?.rows) ?? this.views.baselineRowFor(this.data.sessions?.rows);
    const viewingBaseline = this.selectedProfileId !== undefined && this.selectedProfileId === this.baselineCaptureId;
    const modes: [DeltaMode, string][] = [['both', '± + %'], ['percent', '%'], ['off', 'Off']];
    return m('.ap-baseline-bar', {role: 'status'},
      m('span.ap-baseline-bar__label',
        m('span.ap-baseline-bar__swatch', {'aria-hidden': 'true', title: 'Green bars mark baseline values'}),
        viewingBaseline ? 'Baseline profile: ' : 'Comparing against baseline: ',
        row && m('span.ap-baseline-bar__icon', harnessIcons(row.harness)),
        m('strong', row ? profileDisplayLabel(row) : `profile ${this.baselineCaptureId}`),
        row && m('span.ap-muted', ` · ${value(row.harness)} · ${value(row.model)}`)),
      m('span.ap-baseline-bar__modes', m('span.ap-label', 'Deltas'), modes.map(([mode, label]) =>
        m(Button, {label, compact: true, 'aria-pressed': String(this.deltaMode === mode),
          variant: this.deltaMode === mode ? ButtonVariant.Filled : ButtonVariant.Minimal,
          onclick: () => {this.deltaMode = mode;}}))),
      m(Button, {label: 'Clear baseline', icon: 'bookmark_remove', compact: true,
        variant: ButtonVariant.Minimal, onclick: () => {this.baselineCaptureId = undefined;}}));
  }

  private renderProfilePicker(profiles: Row[], selected: Row): m.Children {
    const selectedIndex = profiles.findIndex(row => number(row.capture_id) === number(selected.capture_id));
    const current = profilePickerOption(selected, Math.max(0, selectedIndex));
    return m('.ap-profile-picker',
      m(Popup, {
        className: 'pf-popup-menu ap-profile-menu',
        position: PopupPosition.BottomStart,
        showArrow: false,
        fitContent: true,
        onChange: (open) => {
          this.profilePickerOpen = open;
          if (!open) this.profilePickerTrigger?.focus();
        },
        trigger: m(MenuItem, {
          'id': 'agentprof-profile',
          'className': 'ap-profile-trigger',
          'label': current.content,
          'title': current.description,
          'aria-label': current.description,
          'aria-expanded': String(this.profilePickerOpen),
          'aria-haspopup': 'menu',
          'rightIcon': 'expand_more',
          'closePopupOnClick': false,
          'oncreate': ({dom}) => {this.profilePickerTrigger = dom as HTMLButtonElement;},
          'onremove': () => {this.profilePickerOpen = false; this.profilePickerTrigger = undefined;},
          'onkeydown': (e: KeyboardEvent) => {
            if (!this.profilePickerOpen && e.key === 'ArrowDown') {
              e.preventDefault();
              this.profilePickerTrigger?.click();
            }
          },
        }),
      },
      this.profilePickerOpen && m(Menu, {
        'role': 'menu',
        'aria-label': 'Profiles',
        'onkeydown': (e: KeyboardEvent) => {
          if (e.key === 'Tab') {
            this.profilePickerTrigger?.click();
            return;
          }
          const item = e.target as HTMLButtonElement;
          const menu = e.currentTarget as HTMLElement;
          let next: Element | null;
          switch (e.key) {
            case 'Home': next = menu.firstElementChild; break;
            case 'End': next = menu.lastElementChild; break;
            case 'ArrowDown': next = item.nextElementSibling ?? menu.firstElementChild; break;
            case 'ArrowUp': next = item.previousElementSibling ?? menu.lastElementChild; break;
            default: return;
          }
          if (next instanceof HTMLButtonElement) {e.preventDefault(); next.focus();}
        },
      },
      profiles.map((candidate, index) => {
        const option = profilePickerOption(candidate, index);
        const candidateId = number(candidate.capture_id);
        const isCurrent = candidateId === number(selected.capture_id);
        return m(MenuItem, {
          'key': candidateId,
          'label': option.content,
          'title': option.description,
          'aria-label': option.description,
          'role': 'menuitemradio',
          'aria-checked': String(isCurrent),
          'tabindex': -1,
          'active': isCurrent,
          'rightIcon': isCurrent ? 'check' : undefined,
          'className': 'ap-profile-item',
          'oncreate': ({dom}) => {if (isCurrent) (dom as HTMLButtonElement).focus();},
          'onclick': () => {if (!isCurrent) this.selectProfile(candidateId);},
        });
      }))),
      m('span.ap-profile-count', `${profiles.length} profile${profiles.length === 1 ? '' : 's'}`));
  }

  private inferenceSummary(coverage: Row, spans: ProfilerSpan[], hasAccelerator: boolean) {
    // A device can appear in several windows belonging to the same profile.
    const acceleratorLabels = [...new Set(spans.flatMap(span => span.acceleratorLabels ?? []))];
    const {hardwareText, icons} = spanAcceleratorPresentation({acceleratorLabels});
    const responses = number(coverage.matched_responses);
    const steps = number(coverage.recorded_steps);
    return m('section.ap-inference-summary', {'aria-label': 'SGLang inference'},
      m('.ap-inference-overview',
        m('h3', 'SGLang inference'),
        m('span.ap-muted', `${responses} matched response${responses === 1 ? '' : 's'} · ` +
          `${steps} recorded step${steps === 1 ? '' : 's'}`)),
      (hardwareText || hasAccelerator) && m('.ap-inference-device',
        icons ?? m(Icon, {icon: 'developer_board'}),
        hasAccelerator ? m(Button, {
          label: hardwareText || 'Accelerator', rightIcon: 'arrow_forward',
          title: 'Open Accelerator', 'aria-label': `Open Accelerator: ${hardwareText || 'device details'}`,
          variant: ButtonVariant.Minimal,
          onclick: () => this.selectInference('accelerator', this.linkedSpans.find(item =>
            item.root === this.selectedProfileId && number(item.coverage.accelerator) > 0)?.span.id),
        }) : m('span', hardwareText)),
      m(Button, {
        label: 'Explore inference', rightIcon: 'arrow_forward',
        'aria-label': 'Explore inference', variant: ButtonVariant.Minimal,
        onclick: () => this.selectInference(),
      }),
      m(Button, {
        label: 'Explore in Turns', rightIcon: 'arrow_forward',
        'aria-label': 'Explore SGLang inference in Turns',
        variant: ButtonVariant.Minimal,
        onclick: () => this.selectTab('Turns'),
      }));
  }

  private renderInference(trace: Trace, linked: LinkedSpan[], section: string) {
    const window = linked.find(item => item.span.id === this.selectedSpanId) ?? linked[0];
    const profileId = this.selectedProfileId;
    if (!window || profileId === undefined) return m('p.ap-muted', 'No linked inference window.');
    const active = window.span;
    const model = String(window.coverage.models ?? '');
    const {hardwareText, icons} = spanAcceleratorPresentation(active);
    const analysis = (steps: boolean) => [m(InferenceAnalysis, {
      key: `${profileId}:${active.id}:${steps ? this.inferenceMessageId ?? 'all' : 'summary'}`, host: traceHost(trace), profileId, spanId: active.id, steps,
      messageId: steps ? this.inferenceMessageId : undefined,
      read: (sql: string) => this.readDetails(sql),
      selectSteps: (messageId?: number) => this.selectInference('steps', active.id, messageId),
    })];
    return m('.ap-profiler-tab',
      m('.ap-inference-header',
        m('h1', 'Inference'),
        m('strong', 'SGLang'),
        model && m('span', model),
        hardwareText && m('span.ap-inference-hardware', icons, hardwareText),
        linked.length > 1 && m('label.ap-selector', 'Profiling window ',
          m('select', {
            value: String(active.id),
            onchange: (e: Event) => this.selectInference('summary', Number((e.target as HTMLSelectElement).value)),
          }, linked.map(({span}) => m('option', {value: String(span.id)}, `${span.name} #${span.id}`)))),
        m('span.ap-muted', `${duration(Number(active.duration) / 1e6)} profiling window`)),
      m(PyTorchOverview, {
        trace, spans: [active],
        embedded: {
          tab: section, select: (key: string) => this.selectInference(key),
          steps: analysis(true), summary: analysis(false),
        },
      }),
    );
  }

  view({attrs: {trace, subpage}}: m.CVnode<Attrs>): m.Children {
    this.trace = trace;
    const effectiveSubpage = overviewSubpage(trace, subpage);
    saveLayout(trace);
    const subpageChanged = effectiveSubpage !== this.lastSubpage;
    this.lastSubpage = effectiveSubpage;
    const routeTab = tabFromSubpage(effectiveSubpage);
    const routeCustomKey = customTabKeyFromSubpage(effectiveSubpage);
    if (routeCustomKey !== undefined) {
      if (getCustomTabStore(trace).getTabByKey(routeCustomKey) !== undefined) {
        this.customTabKey = routeCustomKey;
      } else if (this.customTabKey === routeCustomKey) {
        this.customTabKey = undefined;
      }
    } else if (routeTab !== undefined) {
      this.customTabKey = undefined;
      if (routeTab !== this.tab) {
        this.tab = routeTab;
        this.loader?.open(routeTab);
      }
    } else if (subpageChanged && effectiveSubpage === '' && (this.tab !== 'Summary' || this.customTabKey !== undefined)) {
      this.customTabKey = undefined;
      this.tab = 'Summary';
      this.loader?.open('Summary');
    }
    const customTabs = getCustomTabStore(trace).listTabs();
    const customTab = this.customTabKey !== undefined
      ? customTabs.find((candidate) => candidate.key === this.customTabKey)
      : undefined;
    const currentRoutePage = trace.getCurrentRoute?.()?.page ?? '/agentprof';
    const isWideViewport = isWideSplitViewport();
    const splitEnabled = isSplitSecondaryEnabled(trace.settings);
    const systemSummary = this.data.system_summary?.rows?.[0];
    const hasSystemData = number(systemSummary?.has_system_data) === 1;
    const unalignedSystem = number(systemSummary?.unaligned_system_machine) === 1;
    const showSystemTab = hasSystemData || unalignedSystem || this.tab === 'System';
    const linked = this.linkedSpans.filter(item => item.root === this.selectedProfileId);
    const inference = linked[0]?.coverage;
    const inferenceSection = effectiveSubpage?.split('/')[2] || 'summary';
    const tabs: [Tab, string][] = [
      ['Summary', 'dashboard'], ['Turns', 'forum'],
      ['Tools', 'build'], ['Context', 'data_usage'], ['Sessions', 'account_tree'],
      ...(showSystemTab ? [['System', 'memory'] as [Tab, string]] : []),
      ...(inference ? [['Inference', 'developer_board'] as [Tab, string]] : []),
    ];
    if (isWideViewport && isOverviewCollapsed()) {
      const expandOverview = () => {
        setOverviewCollapsed(false);
        if (
          currentRoutePage === '' ||
          currentRoutePage === '/' ||
          currentRoutePage === '/agentprof'
        ) {
          closeSecondaryPane(trace);
        }
      };
      const recordingTitle = trace.traceInfo.traceTitle || 'multiple traces';
      const iphoneStyle = isIPhone();
      return m(
        'aside.ap-page.ap-page--collapsed',
        {
          'className': iphoneStyle ? 'ap-page--collapsed-iphone' : undefined,
          'aria-label': `Collapsed overview (${recordingTitle})`,
          'onclick': expandOverview,
        },
        m(
          '.ap-collapsed-bubble.ap-collapsed-bubble--single',
          m(
            'button.ap-collapsed-btn',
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
        m(
          '.ap-collapsed-bubble',
          {'role': 'toolbar', 'aria-label': 'Overview sections'},
          tabs.map(([tab, icon]) =>
            m(
              'button.ap-collapsed-btn',
              {
                'type': 'button',
                'title': tab,
                'aria-label': tab,
                'aria-pressed': String(this.tab === tab),
                'onclick': (e: MouseEvent) => {
                  e.stopPropagation();
                  this.tab = tab;
                  this.loader?.open(tab);
                  setOverviewCollapsed(false);
                  navigate(trace, `/agentprof/${tab.toLowerCase()}`);
                },
              },
              m(Icon, {icon, filled: this.tab === tab}),
            ),
          ),
        ),
      );
    }
    const summary = this.data.summary?.rows?.[0];
    const profiles = this.profiles;
    const aligned = summary !== undefined && number(summary.clock_errors) === 0;
    const selectedProfile = profiles?.find(row => number(row.capture_id) === this.selectedProfileId);
    const views = this.views;
    views.show({
      data: this.data, profiles, profileId: this.selectedProfileId, baselineCaptureId: this.baselineCaptureId,
      baselineData: this.baselineCacheData(), deltaMode: this.deltaMode,
    });
    setOverviewActiveContext(trace, {
      activeTabKey: customTab?.key ?? (this.tab === 'Inference' && inferenceSection !== 'summary'
        ? 'inference/' + inferenceSection : this.tab.toLowerCase()),
      selectedCaptureId: this.selectedProfileId,
      baselineCaptureId: this.baselineCaptureId,
      sessions: profiles?.map((row) => ({
        captureId: number(row.capture_id),
        session: value(row.session),
        harness: value(row.harness),
        model: value(row.model),
      })),
    });
    const profilerActive = !customTab && this.tab === 'Inference';
    const builtinContent = profilerActive ? undefined : m('.ap-content',
        m('h1', this.tab === 'Summary' ? 'What your trace says about agent activity' : this.tab),
        this.tab === 'Turns'
          ? (this.data.turns?.rows?.length ?? 0) > 0 && m('p.ap-intro', 'Expand a turn to inspect model responses and tool calls.')
          : m('p.ap-intro', 'Explore the recorded work, then follow an operation into the timeline.'),
        this.profilesError && m('.ap-error', {role: 'alert'}, `Could not list profiles: ${this.profilesError}`),
        this.tab === 'Summary' ? [
          views.overviewCard(inference && this.inferenceSummary(inference, linked.map(item => item.span),
            linked.some(item => number(item.coverage.accelerator) > 0))),
          views.activityCard(),
          views.contextSummaryCard(),
          views.modelsCard(),
          views.topToolsCard(),
          views.parallelCard(),
          views.hostCard(),
          views.healthCard(),
        ] : this.tab === 'Turns' ? [
          views.turns(rows => this.loader && m(TurnsView, {
            host: traceHost(trace), rows, read: (sql: string) => this.readDetails(sql),
            exploreInference: (spanId: number, messageId: number) => this.selectInference('steps', spanId, messageId),
            loader: this.loader, clockAligned: aligned,
            systemByPrompt: hasSystemData && this.data.system_turns?.rows
              ? new Map(this.data.system_turns.rows.map(r => [number(r.prompt_id), r])) : undefined,
          })),
          views.unassignedTurnsNote(),
          this.data.turns?.rows?.length === 0 && views.responsesCard(),
        ] : this.tab === 'Tools' ? [
          views.toolSummaryCard(),
          views.scriptsCard(),
          views.toolProcessesCard(),
          views.toolCallsCard(),
        ] : this.tab === 'Context' ? views.contextCard()
          : this.tab === 'System' ? [
            views.systemCard(),
            views.processesCard(),
            views.threadsCard(),
            views.toolSystemCard(),
          ]
          : views.sessionsCard(),
      );
    const content = customTab !== undefined
      ? m('.ap-content',
          m('h1', customTab.title),
          m('p.ap-intro', 'Custom cards created through the Intelletto assistant. Ask it to add, update, or remove cards on this tab.'),
          m(CustomTabView, {trace, tab: customTab, onTabEmpty: () => this.closeCustomTab(trace, customTab)}))
      : builtinContent;
    const splitTimelineOpen =
      splitEnabled && isWideViewport && currentRoutePage === '/viewer';
    const isCurrentBaseline =
      this.selectedProfileId !== undefined && this.baselineCaptureId === this.selectedProfileId;
    return m('main.ap-page', m('.ap-inner',
      m('header.ap-header',
        m('.ap-toolbar',
          m('.ap-selectors',
            profiles !== undefined && profiles.length > 0 && selectedProfile &&
              m('.ap-selector',
                m('label.ap-label', {for: 'agentprof-profile'}, 'Profile'),
                this.renderProfilePicker(profiles, selectedProfile))),
          m('.ap-toolbar-actions',
            selectedProfile && ((profiles?.length ?? 0) > 1 || this.baselineCaptureId !== undefined) &&
              m(Button, {
                label: isCurrentBaseline ? 'Clear baseline' : 'Set as baseline',
                icon: 'compare_arrows',
                active: isCurrentBaseline,
                variant: ButtonVariant.Outlined,
                onclick: () => {
                  this.baselineCaptureId = isCurrentBaseline ? undefined : number(selectedProfile.capture_id);
                },
              }),
            m(Button, {
              label: splitTimelineOpen ? 'Close timeline' : 'Open timeline',
              icon: 'timeline',
              variant: splitTimelineOpen ? ButtonVariant.Outlined : ButtonVariant.Filled,
              onclick: () => splitTimelineOpen ? closeSecondaryPane(trace) : navigate(trace, '/viewer'),
            }),
            isWideViewport && splitEnabled && m(Button, {
              icon: 'left_panel_close',
              title: 'Collapse overview',
              'aria-label': 'Collapse overview',
              variant: ButtonVariant.Minimal,
              onclick: () => {
                setOverviewCollapsed(true);
                if (currentRoutePage === '/agentprof') {
                  navigate(trace, '/viewer');
                }
              },
            }))),
        (profiles?.length ?? 0) > 1 && this.baselineCaptureId === undefined &&
          m('p.ap-baseline-hint',
            'To compare profiles, select a profile, choose ',
            m('strong', 'Set as baseline'),
            ', then select another profile.'),
        m('.ap-banner', m(Icon, {icon: 'smart_toy'}), `Recording ${trace.traceInfo.traceTitle || 'multiple traces'}`),
        this.baselineBar()),
      this.loading ? this.renderLoadProgress() : [
      m(Tabs, {className: 'ap-tabs', activeTabKey: customTab?.key ?? this.tab,
        onTabChange: key => {
          if (isCustomTabKey(key)) this.selectCustomTab(key);
          else this.selectTab(key as Tab);
        },
        tabs: [
          ...tabs.map(([tab, icon]) => ({key: tab, title: tab, leftIcon: icon,
            content: customTab === undefined && tab === this.tab ? content : undefined})),
          ...customTabs.map((custom) => ({key: custom.key, title: custom.title, leftIcon: custom.icon,
            closeButton: true, onClose: () => this.closeCustomTab(trace, custom),
            content: customTab?.key === custom.key ? content : undefined})),
        ],
      }),
      // Keep a single component mounted across profiler tabs so links between
      // functions, operators and kernels retain the selected span and focus.
      profilerActive && this.renderInference(trace, linked, inferenceSection),
      this.loadSteps.length > 0 && m('details.ap-profile-load-timings', {
        open: this.saved.timings.get(),
        ontoggle: (event: Event) => this.saved.timings.set((event.target as HTMLDetailsElement).open),
      },
        m('summary', 'Profile load timings'),
        renderProfileLoadTimings({steps: this.loadSteps, totalLoadMs: this.totalLoadMs, className: 'ap-card'})),
      ],
    ));
  }
}
