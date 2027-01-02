// SPDX-License-Identifier: Apache-2.0

import type {PerfettoPlugin} from '../../public/plugin';
import m from 'mithril';
import {
  closeSecondaryPane,
  exampleHref,
  markExample,
  restoreLayout,
  setLoadTimingsLabel,
  setLoadTimingsVisible,
  setOverviewCollapsed,
} from './navigation';
import {Overview} from './overview';
import {createTurnSetup} from './overview_loader';
import {
  COMMAND_QUERIES,
  DETECT_QUERY,
  TRACE_RESPONSE_DATASET_SQL,
  TRACE_SLICE_DATASET_SQL,
  WORKSPACE_COUNTERS_QUERY,
  WORKSPACE_TRACKS_QUERY,
} from './overview_queries';
import {AGENTPROF_SQL_PACKAGE} from './sql_package';
import {AppImpl} from '../../core/app_impl';
import {openWithUiState, parseUiState} from '../../core/embedder/agentprof_ui_state';
import {Router} from '../../core/router';
import type {SerializedAppState} from '../../core/state_serialization_schema';
import type {RouteArgs} from '../../public/route_schema';
import {inIOSApp, registerHostOpenTrace} from '../../core/embedder/agentprof_open_trace';
import {enableSplitViewByDefault} from '../../core/embedder/agentprof_split_view';
import {keepUiStateOnReload} from '../../core/embedder/agentprof_reload';
import {saveViewsWithTrace} from '../../core/embedder/agentprof_trace_state';
import type {App} from '../../public/app';
import type {Trace} from '../../public/trace';
import {cacheTrace} from '../../core/cache_manager';
import {tarFileListToBlob} from '../../core/trace_stream';
import {TrackNode} from '../../public/workspace';
import {SliceTrack} from '../../components/tracks/slice_track';
import {ThreadSliceDetailsPanel} from '../../components/details/thread_slice_details_tab';
import {SourceDataset} from '../../trace_processor/dataset';
import {LONG, NUM, NUM_NULL, STR, STR_NULL} from '../../trace_processor/query_result';
import PyTorchProfilerPlugin from '../org.pytorch.PyTorchProfiler';
import QueryPagePlugin from '../dev.perfetto.QueryPage';
import TrackEventPlugin from '../dev.perfetto.TrackEvent';
import IntellettoPlugin from '../dev.perfetto.Intelletto';
import {registerAgentProfIntellettoTools} from './intelletto_tools';
import ProcessThreadGroupsPlugin from '../dev.perfetto.ProcessThreadGroups';
import SchedPlugin from '../dev.perfetto.Sched';
import CpuFreqPlugin from '../dev.perfetto.CpuFreq';
import LinuxPerfPlugin from '../dev.perfetto.LinuxPerf';
import StackSamplesPlugin from '../dev.perfetto.StackSamples';
import TraceProcessorTrackPlugin from '../dev.perfetto.TraceProcessorTrack';
import {trackDisplayName} from './track_names';
import {registerUiStateCommands, registerUiStateTool, showMissingUiState, showUiStateError} from './ui_state_commands';
import {EXAMPLE_TRACE_BASE64} from './example_trace';
import {COMPARISON_EXAMPLE_TRACE_BASE64} from './comparison_example_trace';
import {CLAUDE_EXAMPLE_TRACE_BASE64} from './claude_example_trace';
import {CODEX_EXAMPLE_TRACE_BASE64} from './codex_example_trace';
import {MUSE_EXAMPLE_TRACE_BASE64} from './muse_example_trace';
import {ANTIGRAVITY_EXAMPLE_TRACE_BASE64} from './antigravity_example_trace';
import {SGLANG_EXAMPLE_TRACE_BASE64} from './sglang_example_trace';
import {GLIMMER_EXAMPLE_TRACE_BASE64} from './glimmer_example_trace';
import {REVIEW_COST_EXAMPLE_TRACE_BASE64} from './review_cost_example_trace';
import {registerDrive} from './drive';
import {registerReportLinks} from './report_links';
import {EXAMPLE_STATES} from './example_states';
import {
  type Example,
  EXAMPLES,
  exampleStartRoute,
  requestedExampleRoute,
} from './examples';

interface BundledExample extends Example {
  readonly base64: string;
}

export default class implements PerfettoPlugin {
  static readonly id = 'dev.agentprof.Agentprof';
  static readonly description = 'Agent timelines and analysis for coding harness recordings';
  static readonly dependencies = [
    QueryPagePlugin,
    PyTorchProfilerPlugin,
    TrackEventPlugin,
    IntellettoPlugin,
    ProcessThreadGroupsPlugin,
    SchedPlugin,
    CpuFreqPlugin,
    LinuxPerfPlugin,
    StackSamplesPlugin,
    TraceProcessorTrackPlugin,
  ];

  static onActivate(app: App): void {
    try {
      AppImpl.instance.addSqlPackages([AGENTPROF_SQL_PACKAGE]);
      enableSplitViewByDefault(AppImpl.instance.settings);
    } catch {
      // Minimal unit-test harnesses may invoke onActivate without AppImpl.
    }
    registerHostOpenTrace(app);
    const drive = inIOSApp() ? undefined : registerDrive(app);
    // The example state that the open trace was opened in.
    let opened: {engineId: string; example: string; state: string} | undefined;
    const loadExample = async ({routeId: id, traceName: title, base64}: BundledExample, perfetto?: SerializedAppState) => {
      const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
      const trace = await AppImpl.instance.openTraceFromBuffer({
        buffer: bytes.buffer,
        title,
        fileName: id === EXAMPLES.endToEnd.routeId ? `${title}.tar` : `${title}.pftrace`,
      }, perfetto);
      markExample(trace, id);
      return trace;
    };
    const openExample = async (example: BundledExample, route = exampleStartRoute(example), stateName?: string) => {
      const {routeId: id} = example;
      const open = (perfetto?: SerializedAppState) => loadExample(example, perfetto);
      const show = (page: string, state?: string) => {
        // Drop any previous trace cache key without triggering Router's 3-step
        // empty-key normalization, and reload the bundled fixture on refresh.
        if (typeof window !== 'undefined' && window.location.hash.includes('local_cache_key=')) {
          window.history.replaceState(null, '', '#!' + page);
        }
        app.navigate(exampleHref(page, id, state));
      };
      const effectiveState = stateName ?? example.defaultState;
      const text = effectiveState === undefined ? undefined : EXAMPLE_STATES[id]?.[effectiveState];
      const state = text === undefined ? undefined : parseUiState(text);
      if (effectiveState === undefined || !state?.ok) {
        await open();
        show(route);
        if (stateName !== undefined) {
          showUiStateError(state?.ok === false ? state.error
            : `This example has no saved UI state called “${stateName}”.`);
        }
        return;
      }
      // Explicit example_state opens on the saved page; defaultState respects the requested route.
      const page = stateName !== undefined ? (state.value.page ?? route) : route;
      const missing = await openWithUiState({...state.value, page}, open, (trace, openedPage) => {
        if (stateName !== undefined) {
          opened = {engineId: trace.engine.engineId, example: id, state: stateName};
        }
        show(openedPage, stateName);
      });
      showMissingUiState(missing);
    };
    const examples: BundledExample[] = [
      {...EXAMPLES.endToEnd, base64: GLIMMER_EXAMPLE_TRACE_BASE64},
      {...EXAMPLES.comparison, base64: COMPARISON_EXAMPLE_TRACE_BASE64},
      {...EXAMPLES.claude, base64: CLAUDE_EXAMPLE_TRACE_BASE64},
      {...EXAMPLES.codex, base64: CODEX_EXAMPLE_TRACE_BASE64},
      {...EXAMPLES.muse, base64: MUSE_EXAMPLE_TRACE_BASE64},
      {...EXAMPLES.antigravity, base64: ANTIGRAVITY_EXAMPLE_TRACE_BASE64},
      {...EXAMPLES.inference, base64: SGLANG_EXAMPLE_TRACE_BASE64},
      {...EXAMPLES.workflow, base64: EXAMPLE_TRACE_BASE64},
      {...EXAMPLES.reviewCost, base64: REVIEW_COST_EXAMPLE_TRACE_BASE64},
    ];
    examples.forEach((example, index) => {
      app.commands.registerCommand({
        id: example.commandId, name: example.title,
        callback: (state: unknown) => openExample(example, undefined, typeof state === 'string' ? state : undefined),
      });
      app.sidebar.addMenuItem({section: 'trace_files', commandId: example.commandId,
        icon: example.icon, sortOrder: 2.6 + index / 10});
    });
    registerReportLinks((name) => {
      const example = examples.find(({routeId}) => routeId === name);
      return example && ((perfetto) => loadExample(example, perfetto));
    }, drive);
    const openLink = ({agentprof_example: requested, example_state: state}: RouteArgs) => {
      const id = requested === 'codemode' ? 'comparison' :
        requested === 'pi-gemma' ? EXAMPLES.endToEnd.routeId : requested;
      const example = examples.find(candidate => candidate.routeId === id);
      if (example === undefined) return;
      const stateName = typeof state === 'string' ? state : undefined;
      const route = requestedExampleRoute(example, window.location.hash);
      window.history.replaceState(null, '', exampleHref(route, example.routeId, stateName));
      void openExample(example, route, stateName);
    };
    keepUiStateOnReload(app.initialRouteArgs.example_state !== undefined);
    openLink(app.initialRouteArgs);
    // A link with a UI state can also be followed while the UI is open.
    window.addEventListener('hashchange', () => {
      const {args} = Router.getCurrentRoute();
      const {trace, isLoadingTrace} = AppImpl.instance;
      if (args.example_state === undefined || isLoadingTrace) return;
      if (trace !== undefined && trace.engine.engineId === opened?.engineId &&
          opened.example === args.agentprof_example && opened.state === args.example_state) return;
      openLink(args);
    });
  }

  async onTraceLoad(trace: Trace): Promise<void> {
    setLoadTimingsVisible(false);
    setLoadTimingsLabel(undefined);
    // First, because what follows reads the saved state.
    saveViewsWithTrace(trace);
    registerUiStateCommands(trace);
    try {
      const intelletto = trace.plugins?.getPlugin?.(IntellettoPlugin);
      if (intelletto !== undefined) {
        registerAgentProfIntellettoTools(intelletto, trace);
        registerUiStateTool(intelletto);
      }
    } catch {
      // Ignore when IntellettoPlugin is not active in test/minimal environments.
    }
    const detected = await trace.engine.query(DETECT_QUERY);
    if (detected.firstRow({count: NUM}).count === 0) return;
    restoreLayout(trace);
    const rawSource = (
      trace.traceInfo as {
        source?: {type?: string; files?: ReadonlyArray<File>};
        uuid?: string;
      }
    ).source;
    const traceUuid = (trace.traceInfo as {uuid?: string}).uuid;
    if (
      rawSource?.type === 'MULTIPLE_FILES' &&
      rawSource.files &&
      rawSource.files.length > 0 &&
      traceUuid
    ) {
      const traceFiles = rawSource.files.filter(
        (f) =>
          f.name !== 'merge_manifest.json' &&
          f.name !== 'perfetto_manifest.json',
      );
      const files = traceFiles.length > 0 ? traceFiles : rawSource.files;
      const names = files.map((f) => f.name.split(/[/\\]/).pop() ?? f.name);
      void tarFileListToBlob(rawSource.files)
        .then((blob) => blob.arrayBuffer())
        .then((buffer) =>
          cacheTrace(
            {
              type: 'ARRAY_BUFFER',
              buffer,
              title: names[0] ?? 'Merged recording',
              fileName: names.map(encodeURIComponent).join(','),
            },
            traceUuid,
          ),
        )
        .catch(() => undefined);
    }
    const loadTurns = createTurnSetup(() =>
      trace.engine.query('INCLUDE PERFETTO MODULE dev.agentprof.turns;'),
    );
    trace.pages.registerPage({
      route: '/agentprof',
      render: (subpage) =>
        m(Overview, {trace, loadTurns, subpage, key: trace.engine.engineId}),
    });
    trace.commands.registerCommand({
      id: `${devId()}.OpenOverview`, name: 'Open Agent Profiler overview',
      callback: () => {
        setOverviewCollapsed(false);
        closeSecondaryPane(trace);
      },
    });
    trace.sidebar.addMenuItem({section: 'current_trace', text: 'Overview',
      href: '#!/agentprof', action: () => {
        setOverviewCollapsed(false);
        closeSecondaryPane(trace);
      }, icon: 'dashboard', sortOrder: 0});
    trace.initialPage.suggest('/agentprof', 100);

    // Keep the native tracks in Default so timeline links can reveal both
    // agent events and inference work on the same timeline.
    const workspace = trace.defaultWorkspace;
    const nativeNodes = new Map(workspace.flatTracks.flatMap(node =>
      node.uri ? [[node.uri, node] as const] : []));
    const nativeGroups = workspace.flatTracks.filter(node => node.isSummary && node.hasChildren);
    const reusedNode = (uri: string, name: string, sortOrder?: number) => {
      const node = nativeNodes.get(uri) ?? new TrackNode({uri, name});
      node.name = name;
      if (sortOrder !== undefined) node.sortOrder = sortOrder;
      return node;
    };
    const replacedTracks = new Set<number>();
    const tracks = await trace.engine.query(WORKSPACE_TRACKS_QUERY);
    const processTracks = trace.plugins.getPlugin(ProcessThreadGroupsPlugin);
    const processes = new Map<number, TrackNode>();
    const captures = new Map<number, TrackNode>();
    const threadTracks = new Set<number>();
    const mergedSliceTracks = new Set<string>();
    const order: Record<string, number> = {
      'Turns': 5, 'Steps': 8, 'Requests': 10, 'Responses': 15, 'Tools': 20,
      'Tool dispatch': 22, 'Inputs': 24, 'Compaction': 25,
      'Context size': 30, 'Context window': 31,
      'Token usage': 40, 'Context': 45, 'Runtime': 60, 'Tracing': 70,
      'System & OS threads': 80,
    };
    const groups = new Map<TrackNode, Map<string, TrackNode>>();
    const collapsedGroup = (parent: TrackNode, name: string): TrackNode => {
      let children = groups.get(parent);
      if (children === undefined) {
        children = new Map();
        groups.set(parent, children);
      }
      let group = children.get(name);
      if (group === undefined) {
        group = new TrackNode({name, isSummary: true, collapsed: true, sortOrder: order[name]});
        parent.addChildInOrder(group);
        children.set(name, group);
      }
      return group;
    };

    // Ensure dev.agentprof.models is loaded when Responses tracks render TTFT/Streaming phases.
    await trace.engine.query('INCLUDE PERFETTO MODULE dev.agentprof.models;');
    for (const row = tracks.iter({track_id: NUM, capture_id: NUM, upid: NUM_NULL, utid: NUM_NULL,
      session: STR, capture: STR, capture_label: STR_NULL, track_name: STR, process_captures: NUM, single_agent: NUM_NULL, is_subagent: NUM, all_subagents: NUM,
      has_prompts: NUM, capture_only: NUM, steps_only: NUM, mirrors_responses: NUM,
      dispatch_has_overhead: NUM, inputs_has_delegation: NUM, config_slice_count: NUM});
      row.valid(); row.next()) {
      let processGroup = row.upid === null ? undefined : processes.get(row.upid);
      if (processGroup === undefined && row.upid !== null) {
        const nativeProcess = processTracks.getGroupForProcess(row.upid);
        if (nativeProcess !== undefined) {
          processGroup = nativeProcess;
          if (row.all_subagents) processGroup.collapse();
          else processGroup.expand();
          // A process label cannot identify an individual agent when that
          // process hosts several sessions (or a session spans processes).
          if (!row.single_agent) processGroup.subtitle = undefined;
          processes.set(row.upid, processGroup);
        }
      }
      let group = captures.get(row.capture_id);
      if (group === undefined) {
        if (processGroup !== undefined && row.process_captures === 1) {
          group = processGroup;
        } else {
          const label = row.capture_label ?? row.session.split('/').at(-1)!.slice(0, 8);
          group = new TrackNode({name: `${row.is_subagent ? 'Subagent session' : 'Session'} ${label}`,
            subtitle: `Session ${row.session} · Capture ${row.capture}`,
            isSummary: true, collapsed: Boolean(row.is_subagent)});
          (processGroup ?? workspace).addChildInOrder(group);
        }
        captures.set(row.capture_id, group);
      }
      const normalized = row.utid !== null ? row.track_name
        : row.has_prompts ? 'Turns'
        : row.steps_only ? 'Steps'
        : row.track_name === 'Tracing' ? 'Configuration'
        : trackDisplayName(row.track_name);
      const name = normalized;
      // Omit redundant Timeline tracks: 1:1 response duplicates on Steps,
      // root-session Inputs dots without delegation flows, Tool dispatch
      // brackets that add <= 50 ms overhead over Tools, and single static
      // Configuration tracks (already recorded on profile (1)).
      if (row.utid === null && (
        (row.steps_only === 1 && row.mirrors_responses === 1) ||
        (name === 'Inputs' && row.inputs_has_delegation === 0) ||
        (name === 'Tool dispatch' && row.dispatch_has_overhead === 0) ||
        (name === 'Configuration' && row.config_slice_count <= 1)
      )) {
        continue;
      }
      // Physical threads remain unique even when a process hosts several captures.
      const parent = row.utid !== null ? (processGroup ?? group)
        : (name === 'Configuration' || row.capture_only === 1) ? collapsedGroup(group, 'Tracing')
        : group;
      if (['Tools', 'Child workflows'].includes(name)) {
        // The native TrackEvent renderer honors sibling merging and lays out
        // overlapping slices across all of the group's analysis tracks.
        const nativeTrack = trace.tracks.findTrack(t => t.tags?.trackEvent === true &&
          t.tags.trackIds?.includes(row.track_id));
        if (nativeTrack !== undefined) {
          if (!mergedSliceTracks.has(nativeTrack.uri)) {
            parent.addChildInOrder(reusedNode(nativeTrack.uri, name, order[name]));
            mergedSliceTracks.add(nativeTrack.uri);
          }
          continue;
        }
      }
      if (row.utid !== null) {
        // One native OS thread row holds all of its capture spans. Do not
        // duplicate that physical thread under each logical capture group.
        if (threadTracks.has(row.utid)) continue;
        const nativeTrack = trace.tracks.findTrack(t => t.tags?.trackIds?.includes(row.track_id));
        if (nativeTrack !== undefined) {
          const node = reusedNode(nativeTrack.uri, name);
          // Leave native thread slices next to their scheduling state.
          const wrapper = node.parent;
          if (!wrapper || (wrapper.headless && wrapper.children.length === 1)) {
            parent.addChildFirst(node);
            if (wrapper && wrapper.children.length === 0) wrapper.remove();
          }
          threadTracks.add(row.utid);
          continue;
        }
      }
      replacedTracks.add(row.track_id);
      const isResponsesTrack = row.utid === null && name === 'Responses';
      const uri = `${devId()}/track/${row.track_id}`;
      const dataset = isResponsesTrack
        ? new SourceDataset({
          src: TRACE_RESPONSE_DATASET_SQL(row.track_id),
          schema: {id: NUM, ts: LONG, dur: LONG, name: STR, depth: NUM},
        })
        : new SourceDataset({
          src: TRACE_SLICE_DATASET_SQL(row.track_id, row.utid),
          schema: {id: NUM, ts: LONG, dur: LONG, name: STR},
        });
      trace.tracks.registerTrack({
        uri,
        description: trackDisplayName(row.track_name) === 'Requests'
          ? 'Request start through response headers; excludes consuming the response stream.'
          : isResponsesTrack
            ? 'Model response intervals split into TTFT (waiting for first content) and Streaming when recorded.'
            : undefined,
        tags: {trackIds: [row.track_id], utid: row.utid ?? undefined},
        renderer: SliceTrack.create({
          trace, uri,
          rootTableName: 'slice',
          detailsPanel: () => new ThreadSliceDetailsPanel(trace),
          dataset,
          onSliceClick: ({slice}) => {
            const rawId = Number(slice.id);
            const sliceId = rawId >= 2000000000 ? rawId - 2000000000
              : rawId >= 1000000000 ? rawId - 1000000000 : rawId;
            trace.selection.selectSqlEvent('slice', sliceId);
          },
        }),
      });
      if (row.utid !== null) {
        parent.addChildFirst(new TrackNode({uri, name}));
        threadTracks.add(row.utid);
      } else {
        parent.addChildInOrder(new TrackNode({uri, name, sortOrder: order[name]}));
      }
    }
    // Reuse native counter renderers, including sample selection and scaling.
    // Descriptors without samples must not imply that usage was recorded.
    const counters = await trace.engine.query(WORKSPACE_COUNTERS_QUERY);
    for (const row = counters.iter({id: NUM, name: STR, group_name: STR_NULL, capture_id: NUM});
      row.valid(); row.next()) {
      const track = trace.tracks.findTrack(t => t.tags?.trackIds?.includes(row.id));
      let group = captures.get(row.capture_id);
      if (track !== undefined && group !== undefined) {
        if (row.group_name !== null) group = collapsedGroup(group, row.group_name);
        group.addChildInOrder(reusedNode(track.uri, row.name, order[row.name]));
      }
    }
    // Remove raw leaf rows fully covered by an agent renderer. Never hide a
    // mixed track that still contains native events without a replacement.
    for (const [uri, node] of nativeNodes) {
      const ids = trace.tracks.getTrack(uri)?.tags?.trackIds;
      if (node.children.length === 0 && ids?.length && ids.every(id => replacedTracks.has(id))) {
        node.remove();
      }
    }
    // Moving rows into agent groups can leave their recorded groups empty.
    // Go from the innermost group outward, because removing one can empty its parent.
    for (const node of nativeGroups.reverse()) {
      if (!node.hasChildren) node.remove();
    }
    for (const node of nativeNodes.values()) {
      if (node.parent && node.name === 'agentprof.capture') {
        node.name = 'Raw agent tracks';
        node.collapse();
      }
    }
    for (const [title, query] of Object.entries(COMMAND_QUERIES)) {
      const commandId = `${devId()}.${title.replaceAll(' ', '')}`;
      trace.commands.registerCommand({
        id: commandId,
        name: `Agent Profiler: ${title}`,
        callback: () => trace.plugins.getPlugin(QueryPagePlugin)
          .addQueryResultsTab({title: `Agent Profiler: ${title}`, query}, commandId),
      });
    }
  }
}

function devId(): string {
  return 'dev.agentprof.Agentprof';
}
