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
import {elementIsEditable} from '../../base/dom_utils';
import {Duration, Time, type duration} from '../../base/time';
import {KeyMapping} from '../../base/wasd_key_mapping';
import {
  eventLinkIcon,
  type ViewHost,
} from '../../core/embedder/agentprof_view_host';
import {
  isId,
  unsavedState,
  type ViewState,
  TableState,
} from '../../core/embedder/agentprof_view_state';
import {Button, ButtonVariant} from '../../widgets/button';
import type {CudaGraphNode, CudaGraphSummary} from './overview_data';
import {
  CallInstancesSection,
  renderCopyableKernelName,
  sessionFact,
  shareBar,
} from './waterfall';

export interface CudaGraphEdge {
  readonly fromNodeId: number;
  readonly toNodeId: number;
  readonly explicit: boolean;
  readonly crossStream: boolean;
  readonly critical: boolean;
}

export interface CudaGraphRenderItem {
  readonly kind: 'node' | 'cluster';
  readonly key: string;
  readonly stream: number;
  readonly laneIndex: number;
  readonly startOffsetNs: bigint;
  readonly endOffsetNs: bigint;
  readonly durationNs: bigint;
  readonly xPct: number;
  readonly widthPct: number;
  readonly node?: CudaGraphNode;
  readonly count: number;
  readonly critical: boolean;
  readonly collective: boolean;
  readonly nodeIds: ReadonlyArray<number>;
}

export interface CudaGraphLayout {
  readonly streams: ReadonlyArray<number>;
  readonly replayDurationNs: bigint;
  readonly windowStartNs: bigint;
  readonly windowEndNs: bigint;
  readonly criticalPathDurationNs: duration;
  readonly criticalNodeIds: ReadonlySet<number>;
  readonly predecessorsByNode: ReadonlyMap<number, ReadonlyArray<number>>;
  readonly successorsByNode: ReadonlyMap<number, ReadonlyArray<number>>;
  readonly concurrencyBins: ReadonlyArray<number>;
  readonly criticalBins: ReadonlyArray<boolean>;
  readonly items: ReadonlyArray<CudaGraphRenderItem>;
  readonly edges: ReadonlyArray<{
    readonly fromKey: string;
    readonly toKey: string;
    readonly x1Pct: number;
    readonly lane1: number;
    readonly x2Pct: number;
    readonly lane2: number;
    readonly explicit: boolean;
    readonly crossStream: boolean;
    readonly critical: boolean;
  }>;
  readonly totalVisibleNodes: number;
  readonly clusteredNodeCount: number;
}

export interface CudaGraphLayoutOptions {
  readonly windowStartPct?: number;
  readonly windowEndPct?: number;
  readonly maxRenderItems?: number;
  readonly filterText?: string;
  readonly criticalOnly?: boolean;
  readonly selectedNodeId?: number;
}

function shortKernelLabel(name: string): string {
  const trimmed = name.replace(/^void\s+/, '').trim();
  return trimmed.length > 48 ? `${trimmed.slice(0, 45)}…` : trimmed;
}

export function computeCudaGraphLayout(
  graph: CudaGraphSummary,
  options: CudaGraphLayoutOptions = {},
): CudaGraphLayout {
  const nodes = [...graph.nodes].sort((a, b) =>
    a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.nodeId - b.nodeId,
  );
  if (nodes.length === 0) {
    return {
      streams: [],
      replayDurationNs: 0n,
      windowStartNs: 0n,
      windowEndNs: 0n,
      criticalPathDurationNs: 0n,
      criticalNodeIds: new Set(),
      predecessorsByNode: new Map(),
      successorsByNode: new Map(),
      concurrencyBins: [],
      criticalBins: [],
      items: [],
      edges: [],
      totalVisibleNodes: 0,
      clusteredNodeCount: 0,
    };
  }

  const originNs = BigInt(graph.sampleReplayStart);
  let maxEndNs = originNs + BigInt(graph.sampleReplayDuration);
  const streams: number[] = [];
  const streamSet = new Set<number>();
  const nodeById = new Map<number, CudaGraphNode>();

  for (const node of nodes) {
    nodeById.set(node.nodeId, node);
    if (!streamSet.has(node.stream)) {
      streamSet.add(node.stream);
      streams.push(node.stream);
    }
    const endNs = BigInt(node.ts) + BigInt(node.duration);
    if (endNs > maxEndNs) maxEndNs = endNs;
  }
  const replayDurationNs = maxEndNs > originNs ? maxEndNs - originNs : 1n;
  const laneByStream = new Map<number, number>(
    streams.map((s, idx) => [s, idx]),
  );

  // Build effective dependency adjacency in O(V + E).
  const preds = new Map<number, number[]>();
  const succs = new Map<number, number[]>();
  for (const node of nodes) {
    preds.set(node.nodeId, []);
    succs.set(node.nodeId, []);
  }

  if (graph.hasExplicitDependencies) {
    for (const node of nodes) {
      for (const predId of node.predecessorNodeIds) {
        if (predId !== node.nodeId && nodeById.has(predId)) {
          preds.get(node.nodeId)!.push(predId);
          succs.get(predId)!.push(node.nodeId);
        }
      }
    }
  } else {
    // Fallback topology when explicit kernel dependency edges are not yet in
    // the trace: chain consecutive kernels within each stream and infer
    // cross-stream fork/join boundaries from stream start/end timestamps.
    const byStream = new Map<number, CudaGraphNode[]>();
    for (const node of nodes) {
      const list = byStream.get(node.stream) ?? [];
      const prev = list[list.length - 1];
      if (prev !== undefined) {
        preds.get(node.nodeId)!.push(prev.nodeId);
        succs.get(prev.nodeId)!.push(node.nodeId);
      }
      list.push(node);
      byStream.set(node.stream, list);
    }
    const primaryStream = streams[0];
    const primaryNodes =
      primaryStream !== undefined ? (byStream.get(primaryStream) ?? []) : [];
    if (primaryNodes.length > 0 && streams.length > 1) {
      for (let sIdx = 1; sIdx < streams.length; sIdx++) {
        const secStream = streams[sIdx];
        if (secStream === undefined) continue;
        const secNodes = byStream.get(secStream) ?? [];
        const firstSec = secNodes[0];
        const lastSec = secNodes[secNodes.length - 1];
        if (firstSec === undefined || lastSec === undefined) continue;
        const lastSecEnd = BigInt(lastSec.ts) + BigInt(lastSec.duration);
        // Find latest primary kernel ending at or before firstSec.ts (fork).
        let forkCandidate: CudaGraphNode | undefined;
        for (const pNode of primaryNodes) {
          if (BigInt(pNode.ts) <= BigInt(firstSec.ts)) {
            forkCandidate = pNode;
          } else {
            break;
          }
        }
        if (forkCandidate) {
          preds.get(firstSec.nodeId)!.push(forkCandidate.nodeId);
          succs.get(forkCandidate.nodeId)!.push(firstSec.nodeId);
        }
        // Find earliest primary kernel starting at or after lastSecEnd (join).
        const joinCandidate = primaryNodes.find(
          (pNode) => BigInt(pNode.ts) >= lastSecEnd,
        );
        if (joinCandidate) {
          preds.get(joinCandidate.nodeId)!.push(lastSec.nodeId);
          succs.get(lastSec.nodeId)!.push(joinCandidate.nodeId);
        }
      }
    }
  }

  // Compute longest-duration critical path in O(V + E).
  const dist = new Map<number, bigint>();
  const critParent = new Map<number, number>();
  let bestEndNodeId = nodes[0]!.nodeId;
  let bestDist = 0n;

  for (const node of nodes) {
    let maxPredDist = 0n;
    let bestPred: number | undefined;
    for (const pId of preds.get(node.nodeId) ?? []) {
      const pDist = dist.get(pId) ?? 0n;
      if (pDist > maxPredDist || bestPred === undefined) {
        maxPredDist = pDist;
        bestPred = pId;
      }
    }
    const d = maxPredDist + BigInt(node.duration);
    dist.set(node.nodeId, d);
    if (bestPred !== undefined) {
      critParent.set(node.nodeId, bestPred);
    }
    if (d >= bestDist) {
      bestDist = d;
      bestEndNodeId = node.nodeId;
    }
  }

  const criticalNodeIds = new Set<number>();
  let cur: number | undefined = bestEndNodeId;
  const visited = new Set<number>();
  while (cur !== undefined && !visited.has(cur)) {
    visited.add(cur);
    criticalNodeIds.add(cur);
    cur = critParent.get(cur);
  }

  // 64-bin concurrency and critical-path minimap in O(V).
  const numBins = 64;
  const concurrencyBins = new Array<number>(numBins).fill(0);
  const criticalBins = new Array<boolean>(numBins).fill(false);
  const totalNsNum = Number(replayDurationNs);
  for (const node of nodes) {
    const startOff = Math.max(0, Number(BigInt(node.ts) - originNs));
    const endOff = Math.min(
      totalNsNum,
      Math.max(
        startOff,
        Number(BigInt(node.ts) + BigInt(node.duration) - originNs),
      ),
    );
    const b0 = Math.max(
      0,
      Math.min(numBins - 1, Math.floor((startOff / totalNsNum) * numBins)),
    );
    const b1 = Math.max(
      b0,
      Math.min(numBins - 1, Math.floor((endOff / totalNsNum) * numBins)),
    );
    const isCrit = criticalNodeIds.has(node.nodeId);
    for (let b = b0; b <= b1; b++) {
      concurrencyBins[b] = (concurrencyBins[b] ?? 0) + 1;
      if (isCrit) criticalBins[b] = true;
    }
  }

  const startPct = Math.max(0, Math.min(99.95, options.windowStartPct ?? 0));
  const endPct = Math.max(
    startPct + 0.05,
    Math.min(100, options.windowEndPct ?? 100),
  );
  const spanPct = Math.max(0.05, endPct - startPct);
  const replayDurFloat = Math.max(1, Number(replayDurationNs));
  const winStartFloat = (startPct / 100) * replayDurFloat;
  const winEndFloat = (endPct / 100) * replayDurFloat;
  const winSpanFloat = Math.max(1e-6, winEndFloat - winStartFloat);
  const windowStartNs = BigInt(Math.round(winStartFloat));
  const windowEndNs = BigInt(Math.round(winEndFloat));

  const filterQuery = (options.filterText ?? '').trim().toLowerCase();
  const criticalOnly = options.criticalOnly ?? false;
  const selectedNodeId = options.selectedNodeId;

  const visibleNodes = nodes.filter((node) => {
    const sOff = BigInt(node.ts) - originNs;
    const eOff = sOff + BigInt(node.duration);
    if (eOff < windowStartNs || sOff > windowEndNs) return false;
    if (criticalOnly && !criticalNodeIds.has(node.nodeId)) return false;
    if (
      filterQuery &&
      !node.name.toLowerCase().includes(filterQuery) &&
      !String(node.nodeId).includes(filterQuery)
    ) {
      return false;
    }
    return true;
  });

  const maxRenderItems = Math.max(16, options.maxRenderItems ?? 120);
  const items: CudaGraphRenderItem[] = [];
  const itemKeyByNodeId = new Map<number, string>();
  let clusteredNodeCount = 0;

  if (visibleNodes.length <= maxRenderItems) {
    for (const node of visibleNodes) {
      const sOff = BigInt(node.ts) - originNs;
      const eOff = sOff + BigInt(node.duration);
      const xPct = ((Number(sOff) - winStartFloat) / winSpanFloat) * 100;
      const rawWidthPct =
        (Math.max(1, Number(eOff - sOff)) / winSpanFloat) * 100;
      const widthPct = Math.max(0.6, rawWidthPct);
      const key = `node:${node.nodeId}`;
      itemKeyByNodeId.set(node.nodeId, key);
      items.push({
        kind: 'node',
        key,
        stream: node.stream,
        laneIndex: laneByStream.get(node.stream) ?? 0,
        startOffsetNs: sOff,
        endOffsetNs: eOff,
        durationNs: BigInt(node.duration),
        xPct,
        widthPct,
        node,
        count: 1,
        critical: criticalNodeIds.has(node.nodeId),
        collective: node.collective ?? false,
        nodeIds: [node.nodeId],
      });
    }
  } else {
    // LOD clustering per stream anchored to replay origin (power-of-two zoom
    // levels) so clusters glide smoothly during continuous zoom/pan without
    // snapping to viewport-relative bucket boundaries.
    const bucketsPerStream = Math.max(
      8,
      Math.floor(maxRenderItems / Math.max(1, streams.length)),
    );
    const zoomLevel = Math.max(0, Math.floor(Math.log2(100 / spanPct)));
    const totalReplayBuckets = bucketsPerStream * Math.pow(2, zoomLevel);
    const bucketWidthNs = Math.max(1, replayDurFloat / totalReplayBuckets);
    const byStream = new Map<number, CudaGraphNode[]>();
    for (const node of visibleNodes) {
      const list = byStream.get(node.stream) ?? [];
      list.push(node);
      byStream.set(node.stream, list);
    }

    for (const stream of streams) {
      const sNodes = byStream.get(stream) ?? [];
      if (sNodes.length === 0) continue;
      const laneIndex = laneByStream.get(stream) ?? 0;
      let group: CudaGraphNode[] = [];
      let currentBucket = -1;

      const flushGroup = () => {
        if (group.length === 0) return;
        if (group.length === 1) {
          const node = group[0]!;
          const sOff = BigInt(node.ts) - originNs;
          const eOff = sOff + BigInt(node.duration);
          const xPct = ((Number(sOff) - winStartFloat) / winSpanFloat) * 100;
          const rawWidthPct =
            (Math.max(1, Number(eOff - sOff)) / winSpanFloat) * 100;
          const key = `node:${node.nodeId}`;
          itemKeyByNodeId.set(node.nodeId, key);
          items.push({
            kind: 'node',
            key,
            stream,
            laneIndex,
            startOffsetNs: sOff,
            endOffsetNs: eOff,
            durationNs: BigInt(node.duration),
            xPct,
            widthPct: Math.max(0.6, rawWidthPct),
            node,
            count: 1,
            critical: criticalNodeIds.has(node.nodeId),
            collective: node.collective ?? false,
            nodeIds: [node.nodeId],
          });
        } else {
          const first = group[0]!;
          const last = group[group.length - 1]!;
          const sOff = BigInt(first.ts) - originNs;
          let eOff = BigInt(last.ts) + BigInt(last.duration) - originNs;
          let sumDur = 0n;
          let longest = first;
          let anyCrit = false;
          let anyColl = false;
          const ids: number[] = [];
          for (const n of group) {
            const nEnd = BigInt(n.ts) + BigInt(n.duration) - originNs;
            if (nEnd > eOff) eOff = nEnd;
            sumDur += BigInt(n.duration);
            if (n.duration > longest.duration) longest = n;
            if (criticalNodeIds.has(n.nodeId)) anyCrit = true;
            if (n.collective) anyColl = true;
            ids.push(n.nodeId);
          }
          const xPct = ((Number(sOff) - winStartFloat) / winSpanFloat) * 100;
          const rawWidthPct =
            (Math.max(1, Number(eOff - sOff)) / winSpanFloat) * 100;
          const key = `cluster:${stream}:${currentBucket}:${first.nodeId}`;
          for (const id of ids) itemKeyByNodeId.set(id, key);
          clusteredNodeCount += group.length;
          items.push({
            kind: 'cluster',
            key,
            stream,
            laneIndex,
            startOffsetNs: sOff,
            endOffsetNs: eOff,
            durationNs: sumDur,
            xPct,
            widthPct: Math.max(1.2, rawWidthPct),
            node: longest,
            count: group.length,
            critical: anyCrit,
            collective: anyColl,
            nodeIds: ids,
          });
        }
        group = [];
      };

      for (const node of sNodes) {
        const sOff = BigInt(node.ts) - originNs;
        const bucket = Math.max(0, Math.floor(Number(sOff) / bucketWidthNs));
        if (node.nodeId === selectedNodeId) {
          flushGroup();
          group = [node];
          flushGroup();
          currentBucket = -1;
          continue;
        }
        if (bucket !== currentBucket && group.length > 0) {
          flushGroup();
        }
        currentBucket = bucket;
        group.push(node);
      }
      flushGroup();
    }
  }

  const itemByKey = new Map(items.map((it) => [it.key, it]));
  const seenEdges = new Set<string>();
  const edges: Array<{
    fromKey: string;
    toKey: string;
    x1Pct: number;
    lane1: number;
    x2Pct: number;
    lane2: number;
    explicit: boolean;
    crossStream: boolean;
    critical: boolean;
  }> = [];

  for (const node of visibleNodes) {
    const toKey = itemKeyByNodeId.get(node.nodeId);
    if (!toKey) continue;
    const toItem = itemByKey.get(toKey);
    if (!toItem) continue;
    for (const predId of preds.get(node.nodeId) ?? []) {
      const fromKey = itemKeyByNodeId.get(predId);
      if (!fromKey || fromKey === toKey) continue;
      const fromItem = itemByKey.get(fromKey);
      if (!fromItem) continue;
      const edgeKey = `${fromKey}->${toKey}`;
      if (seenEdges.has(edgeKey)) continue;
      seenEdges.add(edgeKey);
      const isCrit =
        criticalNodeIds.has(predId) &&
        criticalNodeIds.has(node.nodeId) &&
        critParent.get(node.nodeId) === predId;
      edges.push({
        fromKey,
        toKey,
        x1Pct: fromItem.xPct + fromItem.widthPct,
        lane1: fromItem.laneIndex,
        x2Pct: toItem.xPct,
        lane2: toItem.laneIndex,
        explicit: graph.hasExplicitDependencies,
        crossStream: fromItem.laneIndex !== toItem.laneIndex,
        critical: isCrit,
      });
    }
  }

  return {
    streams,
    replayDurationNs,
    windowStartNs,
    windowEndNs,
    criticalPathDurationNs: bestDist,
    criticalNodeIds,
    predecessorsByNode: preds,
    successorsByNode: succs,
    concurrencyBins,
    criticalBins,
    items,
    edges,
    totalVisibleNodes: visibleNodes.length,
    clusteredNodeCount,
  };
}

export interface CudaGraphSectionAttrs {
  /** Keeps open rows and sorting. Without it, they last as long as the table. */
  readonly state?: ViewState;
  readonly host: ViewHost;
  readonly graphs: ReadonlyArray<CudaGraphSummary>;
  readonly deviceKernelTime: duration;
  readonly defaultLimit?: number;
  readonly graphKindLabel?: 'CUDA' | 'HIP';
}

// WASD spring & acceleration constants matching Perfetto's timeline navigation
// (wasd_navigation_handler.ts).
const SNAP_FACTOR = 0.4;
const ACCELERATION_PER_MS = 1 / 50;
const INITIAL_ZOOM_STEP = 0.1;
const ZOOM_RATIO_PER_FRAME = 0.008;
const INITIAL_PAN_STEP_FRAC = 0.05;
const PAN_FRAC_PER_FRAME = 0.008;
const DEFAULT_ANIMATION_DURATION_MS = 700;

interface GraphViewState {
  windowStartPct: number;
  windowEndPct: number;
  filterText: string;
  criticalOnly: boolean;
  selectedNodeId?: number;
  hoverPct?: number;
  panning: -1 | 0 | 1;
  panProgress: number;
  targetPanProgress: number;
  panStartMs: number;
  panEndMs: number;
  zooming: -1 | 0 | 1;
  zoomProgress: number;
  targetZoomProgress: number;
  zoomStartMs: number;
  zoomEndMs: number;
  rafId?: number;
}

/** The zoom, filter and selected node of a graph. */
interface SavedGraphView {
  readonly start: number;
  readonly end: number;
  readonly filter: string;
  readonly critical: boolean;
  readonly node?: number;
}

function isSavedGraphView(value: unknown): value is SavedGraphView {
  const view = (value ?? {}) as Partial<SavedGraphView>;
  return (
    typeof view.start === 'number' &&
    typeof view.end === 'number' &&
    view.start >= 0 &&
    view.end <= 100 &&
    view.end > view.start &&
    typeof view.filter === 'string' &&
    typeof view.critical === 'boolean' &&
    (view.node === undefined || isId(view.node))
  );
}

export class CudaGraphSection implements m.ClassComponent<CudaGraphSectionAttrs> {
  private state!: ViewState;
  private table!: TableState<string>;
  private readonly viewState = new Map<string, GraphViewState>();
  private readonly initialViews = new Map<string, SavedGraphView>();

  oninit({attrs}: m.CVnode<CudaGraphSectionAttrs>) {
    this.state = attrs.state ?? unsavedState();
    this.table = new TableState(this.state, '');
  }

  onremove() {
    for (const state of this.viewState.values()) {
      if (state.rafId !== undefined) {
        cancelAnimationFrame(state.rafId);
        state.rafId = undefined;
      }
    }
  }

  private getState(graph: CudaGraphSummary): GraphViewState {
    let state = this.viewState.get(graph.graphId);
    if (!state) {
      let longest = graph.nodes[0];
      for (const n of graph.nodes) {
        if (n.duration > (longest?.duration ?? 0n)) longest = n;
      }
      const saved = this.savedView(graph).get();
      state = {
        windowStartPct: saved?.start ?? 0,
        windowEndPct: saved?.end ?? 100,
        filterText: saved?.filter ?? '',
        criticalOnly: saved?.critical ?? false,
        selectedNodeId: saved?.node ?? longest?.nodeId,
        panning: 0,
        panProgress: 0,
        targetPanProgress: 0,
        panStartMs: 0,
        panEndMs: 0,
        zooming: 0,
        zoomProgress: 0,
        targetZoomProgress: 0,
        zoomStartMs: 0,
        zoomEndMs: 0,
      };
      this.viewState.set(graph.graphId, state);
    }
    return state;
  }

  private savedView(graph: CudaGraphSummary) {
    return this.state.part(graph.graphId).optional('view', isSavedGraphView);
  }

  // Animations change the view in place, so save it whenever it is drawn.
  private saveView(graph: CudaGraphSummary, state: GraphViewState) {
    const saved = this.savedView(graph);
    const next: SavedGraphView = {
      start: state.windowStartPct,
      end: state.windowEndPct,
      filter: state.filterText,
      critical: state.criticalOnly,
      node: state.selectedNodeId,
    };
    const last = saved.get() ?? this.initialViews.get(graph.graphId);
    if (last === undefined) this.initialViews.set(graph.graphId, next);
    else if (JSON.stringify(last) !== JSON.stringify(next)) saved.set(next);
  }

  private applyZoomStep(
    state: GraphViewState,
    factor: number,
    anchorPct?: number,
  ) {
    const span = state.windowEndPct - state.windowStartPct;
    const anchor =
      anchorPct !== undefined &&
      anchorPct >= state.windowStartPct &&
      anchorPct <= state.windowEndPct
        ? anchorPct
        : (state.windowStartPct + state.windowEndPct) / 2;
    const rel = span > 0 ? (anchor - state.windowStartPct) / span : 0.5;
    const nextSpan = Math.max(0.2, Math.min(100, span * factor));
    const nextStart = Math.max(
      0,
      Math.min(100 - nextSpan, anchor - rel * nextSpan),
    );
    state.windowStartPct = nextStart;
    state.windowEndPct = Math.min(100, nextStart + nextSpan);
  }

  private applyPanStep(state: GraphViewState, deltaFraction: number) {
    const span = state.windowEndPct - state.windowStartPct;
    const shift = span * deltaFraction;
    if (shift < 0) {
      state.windowStartPct = Math.max(0, state.windowStartPct + shift);
      state.windowEndPct = state.windowStartPct + span;
    } else {
      state.windowEndPct = Math.min(100, state.windowEndPct + shift);
      state.windowStartPct = state.windowEndPct - span;
    }
  }

  private stepWasdAnimation(state: GraphViewState, nowMs: number): boolean {
    let active = false;
    if (nowMs < state.panEndMs) {
      const step = (state.targetPanProgress - state.panProgress) * SNAP_FACTOR;
      if (state.panning !== 0) {
        const elapsed = Math.max(0, nowMs - state.panStartMs);
        const velocity = 1 + elapsed * ACCELERATION_PER_MS;
        const targetStep = Math.max(
          PAN_FRAC_PER_FRAME * velocity,
          Math.abs(step),
        );
        state.targetPanProgress += state.panning * targetStep;
      }
      state.panProgress += step;
      if (Math.abs(step) > 1e-4) {
        this.applyPanStep(state, step);
        active = true;
      } else if (state.panning === 0) {
        state.panEndMs = 0;
      }
    }
    if (nowMs < state.zoomEndMs) {
      const step =
        (state.targetZoomProgress - state.zoomProgress) * SNAP_FACTOR;
      if (state.zooming !== 0) {
        const elapsed = Math.max(0, nowMs - state.zoomStartMs);
        const velocity = 1 + elapsed * ACCELERATION_PER_MS;
        const targetStep = Math.max(
          ZOOM_RATIO_PER_FRAME * velocity,
          Math.abs(step),
        );
        state.targetZoomProgress += state.zooming * targetStep;
      }
      state.zoomProgress += step;
      if (Math.abs(step) > 1e-5) {
        this.applyZoomStep(state, 1 - step, state.hoverPct);
        active = true;
      } else if (state.zooming === 0) {
        state.zoomEndMs = 0;
      }
    }
    return active;
  }

  private ensureAnimationLoop(state: GraphViewState) {
    if (
      state.rafId !== undefined ||
      typeof requestAnimationFrame !== 'function'
    ) {
      return;
    }
    const tick = (nowMs: number) => {
      state.rafId = undefined;
      if (this.stepWasdAnimation(state, nowMs)) {
        m.redraw();
        state.rafId = requestAnimationFrame(tick);
      }
    };
    state.rafId = requestAnimationFrame(tick);
  }

  private renderGraphExplorer(
    host: ViewHost,
    graph: CudaGraphSummary,
    graphKindLabel: 'CUDA' | 'HIP' = 'CUDA',
  ): m.Children {
    const state = this.getState(graph);
    this.saveView(graph, state);
    const layout = computeCudaGraphLayout(graph, {
      windowStartPct: state.windowStartPct,
      windowEndPct: state.windowEndPct,
      filterText: state.filterText,
      criticalOnly: state.criticalOnly,
      selectedNodeId: state.selectedNodeId,
    });

    const nodeById = new Map(graph.nodes.map((n) => [n.nodeId, n]));
    const selectedNode =
      (state.selectedNodeId !== undefined
        ? nodeById.get(state.selectedNodeId)
        : undefined) ?? graph.nodes[0];

    const maxConcurrency = Math.max(1, ...layout.concurrencyBins);
    const isZoomed = state.windowStartPct > 0.1 || state.windowEndPct < 99.9;

    const zoomBy = (factor: number, anchorPct?: number) => {
      this.applyZoomStep(state, factor, anchorPct);
    };

    const panBy = (deltaFraction: number) => {
      this.applyPanStep(state, deltaFraction);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (elementIsEditable(e.target)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const code = e.code;
      const key = e.key?.toLowerCase();
      const nowMs = performance.now();

      const zoomDir: -1 | 0 | 1 =
        code === KeyMapping.KEY_ZOOM_IN || key === 'w'
          ? 1
          : code === KeyMapping.KEY_ZOOM_OUT || key === 's'
            ? -1
            : 0;
      if (zoomDir !== 0) {
        e.preventDefault();
        if (state.zooming !== zoomDir) {
          state.zoomProgress = 0;
          state.targetZoomProgress = zoomDir * INITIAL_ZOOM_STEP;
          state.zoomStartMs = nowMs;
        }
        state.zooming = zoomDir;
        state.zoomEndMs = nowMs + DEFAULT_ANIMATION_DURATION_MS;
        this.stepWasdAnimation(state, nowMs);
        this.ensureAnimationLoop(state);
        return;
      }

      const panDir: -1 | 0 | 1 =
        code === KeyMapping.KEY_PAN_LEFT || key === 'a'
          ? -1
          : code === KeyMapping.KEY_PAN_RIGHT || key === 'd'
            ? 1
            : 0;
      if (panDir !== 0) {
        e.preventDefault();
        if (state.panning !== panDir) {
          state.panProgress = 0;
          state.targetPanProgress = panDir * INITIAL_PAN_STEP_FRAC;
          state.panStartMs = nowMs;
        }
        state.panning = panDir;
        state.panEndMs = nowMs + DEFAULT_ANIMATION_DURATION_MS;
        this.stepWasdAnimation(state, nowMs);
        this.ensureAnimationLoop(state);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const code = e.code;
      const key = e.key?.toLowerCase();
      if (
        code === KeyMapping.KEY_ZOOM_IN ||
        code === KeyMapping.KEY_ZOOM_OUT ||
        key === 'w' ||
        key === 's'
      ) {
        state.zooming = 0;
      }
      if (
        code === KeyMapping.KEY_PAN_LEFT ||
        code === KeyMapping.KEY_PAN_RIGHT ||
        key === 'a' ||
        key === 'd'
      ) {
        state.panning = 0;
      }
    };

    const svgWidth = 1000;
    const leftPad = 92;
    const rightPad = 18;
    const topPad = 24;
    const laneHeight = 36;
    const laneCount = Math.max(1, layout.streams.length);
    const svgHeight = topPad + laneCount * laneHeight + 16;
    const plotWidth = svgWidth - leftPad - rightPad;

    const xForPct = (pct: number) => leftPad + (pct / 100) * plotWidth;
    const yForLane = (lane: number) => topPad + lane * laneHeight + 7;
    const nodeHeight = 22;

    const critSharePct =
      layout.replayDurationNs > 0n
        ? Math.min(
            100,
            (Number(layout.criticalPathDurationNs) /
              Number(layout.replayDurationNs)) *
              100,
          ).toFixed(1)
        : '0.0';

    const focusCanvas = (e: Event) => {
      (e.currentTarget as HTMLElement | null)
        ?.closest('.pf-pytorch-cudagraph')
        ?.querySelector<HTMLElement>('.pf-pytorch-cudagraph__canvas-wrap')
        ?.focus({preventScroll: true});
    };

    return m(
      '.pf-pytorch-cudagraph',
      {
        tabindex: -1,
        onkeydown: onKeyDown,
        onkeyup: onKeyUp,
        onfocusout: (e: FocusEvent) => {
          const current = e.currentTarget as HTMLElement | null;
          const related = e.relatedTarget as Node | null;
          if (current && related && current.contains(related)) return;
          state.zooming = 0;
          state.panning = 0;
        },
      },
      m(
        '.pf-pytorch-session-details',
        sessionFact(
          'Critical path',
          `${Duration.humanise(layout.criticalPathDurationNs)} (${critSharePct}% of replay · ${layout.criticalNodeIds.size.toLocaleString()} nodes)`,
        ),
      ),
      m(
        '.pf-pytorch-cudagraph__toolbar',
        m(
          '.pf-pytorch-cudagraph__filters',
          m('input.pf-pytorch-cudagraph__search', {
            'type': 'search',
            'placeholder': 'Filter kernels by name or node ID…',
            'aria-label': `Filter ${graphKindLabel} graph kernels`,
            'value': state.filterText,
            'oninput': (e: Event) => {
              state.filterText = (e.target as HTMLInputElement).value;
            },
          }),
          m(Button, {
            label: 'Critical path only',
            icon: 'route',
            compact: true,
            active: state.criticalOnly,
            variant: ButtonVariant.Outlined,
            onclick: () => {
              state.criticalOnly = !state.criticalOnly;
            },
          }),
        ),
        m(
          '.pf-pytorch-cudagraph__zoom',
          m(
            'span.pf-pytorch-workload__message',
            `${layout.totalVisibleNodes.toLocaleString()} of ${graph.nodeCount.toLocaleString()} nodes` +
              (layout.clusteredNodeCount > 0
                ? ` (${layout.clusteredNodeCount.toLocaleString()} grouped into clusters — zoom in or click a cluster to expand)`
                : ''),
          ),
          isZoomed &&
            m(Button, {
              icon: 'chevron_left',
              title: 'Pan earlier in graph replay',
              compact: true,
              variant: ButtonVariant.Minimal,
              onclick: (e: MouseEvent) => {
                panBy(-0.4);
                focusCanvas(e);
              },
            }),
          m(Button, {
            icon: 'zoom_in',
            label: 'Zoom in',
            compact: true,
            variant: ButtonVariant.Outlined,
            onclick: (e: MouseEvent) => {
              zoomBy(0.5);
              focusCanvas(e);
            },
          }),
          m(Button, {
            icon: 'zoom_out',
            label: 'Zoom out',
            compact: true,
            disabled: !isZoomed,
            variant: ButtonVariant.Outlined,
            onclick: (e: MouseEvent) => {
              zoomBy(2.0);
              focusCanvas(e);
            },
          }),
          isZoomed &&
            m(Button, {
              icon: 'chevron_right',
              title: 'Pan later in graph replay',
              compact: true,
              variant: ButtonVariant.Minimal,
              onclick: (e: MouseEvent) => {
                panBy(0.4);
                focusCanvas(e);
              },
            }),
          isZoomed &&
            m(Button, {
              label: 'Reset view',
              compact: true,
              variant: ButtonVariant.Minimal,
              onclick: (e: MouseEvent) => {
                state.windowStartPct = 0;
                state.windowEndPct = 100;
                focusCanvas(e);
              },
            }),
        ),
      ),
      m(
        '.pf-pytorch-cudagraph__minimap',
        {
          'role': 'img',
          'aria-label': `${graphKindLabel} graph concurrency minimap across 64 replay buckets`,
          'title': `Click a region of the minimap to move the viewport to that slice of the ${graphKindLabel} graph replay`,
          'onclick': (e: MouseEvent) => {
            const el = e.currentTarget as HTMLElement;
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0) return;
            const centerPct = Math.max(
              0,
              Math.min(100, ((e.clientX - rect.left) / rect.width) * 100),
            );
            const span = Math.max(
              0.2,
              Math.min(100, state.windowEndPct - state.windowStartPct),
            );
            const targetSpan = span > 99 ? 25 : span;
            const nextStart = Math.max(
              0,
              Math.min(100 - targetSpan, centerPct - targetSpan / 2),
            );
            state.windowStartPct = nextStart;
            state.windowEndPct = nextStart + targetSpan;
            el.closest('.pf-pytorch-cudagraph')
              ?.querySelector<HTMLElement>('.pf-pytorch-cudagraph__canvas-wrap')
              ?.focus({preventScroll: true});
          },
        },
        layout.concurrencyBins.map((count, idx) => {
          const heightPct =
            count > 0 ? Math.max(15, (count / maxConcurrency) * 100) : 4;
          return m(
            '.pf-pytorch-cudagraph__minimap-bin.pf-pytorch-cudagraph__minimap-bin--active',
            m('.pf-pytorch-cudagraph__minimap-bar', {
              className: layout.criticalBins[idx]
                ? 'pf-pytorch-cudagraph__minimap-bar--critical'
                : undefined,
              style: {height: `${heightPct.toFixed(1)}%`},
            }),
          );
        }),
        state.windowStartPct > 0.05 &&
          m('.pf-pytorch-cudagraph__minimap-curtain', {
            style: {
              left: '0%',
              width: `${state.windowStartPct.toFixed(3)}%`,
            },
          }),
        state.windowEndPct < 99.95 &&
          m('.pf-pytorch-cudagraph__minimap-curtain', {
            style: {
              left: `${state.windowEndPct.toFixed(3)}%`,
              width: `${Math.max(0, 100 - state.windowEndPct).toFixed(3)}%`,
            },
          }),
        isZoomed &&
          m('.pf-pytorch-cudagraph__minimap-viewport', {
            style: {
              left: `${state.windowStartPct.toFixed(3)}%`,
              width: `${Math.max(0.4, state.windowEndPct - state.windowStartPct).toFixed(3)}%`,
            },
          }),
      ),
      m(
        '.pf-pytorch-cudagraph__canvas-wrap',
        {
          'tabindex': 0,
          'aria-label': `${graphKindLabel} graph timeline canvas (use W/S to zoom and A/D to pan)`,
          'onmousedown': (e: MouseEvent) => {
            (e.currentTarget as HTMLElement).focus({preventScroll: true});
          },
          'onmousemove': (e: MouseEvent) => {
            const el = e.currentTarget as HTMLElement;
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0) return;
            const svgX = ((e.clientX - rect.left) / rect.width) * svgWidth;
            const plotFrac = Math.max(
              0,
              Math.min(1, (svgX - leftPad) / plotWidth),
            );
            state.hoverPct =
              state.windowStartPct +
              plotFrac * (state.windowEndPct - state.windowStartPct);
          },
          'onmouseleave': () => {
            state.hoverPct = undefined;
          },
        },
        m(
          'svg.pf-pytorch-cudagraph__svg',
          {
            'viewBox': `0 0 ${svgWidth} ${svgHeight}`,
            'role': 'img',
            'aria-label': `${graphKindLabel} Graph #${graph.graphId} stream topology and kernel DAG`,
          },
          m(
            'defs',
            m(
              'clipPath',
              {id: `pf-cg-plot-clip-${graph.graphId}`},
              m('rect', {
                x: leftPad,
                y: 0,
                width: plotWidth,
                height: svgHeight,
              }),
            ),
            m(
              'marker',
              {
                id: `pf-cg-arrow-${graph.graphId}`,
                viewBox: '0 0 8 8',
                refX: '7',
                refY: '4',
                markerWidth: '5',
                markerHeight: '5',
                orient: 'auto-start-reverse',
              },
              m('path', {
                d: 'M 0 1 L 7 4 L 0 7 z',
                fill: 'var(--pf-color-text-muted)',
              }),
            ),
            m(
              'marker',
              {
                id: `pf-cg-arrow-crit-${graph.graphId}`,
                viewBox: '0 0 8 8',
                refX: '7',
                refY: '4',
                markerWidth: '5',
                markerHeight: '5',
                orient: 'auto-start-reverse',
              },
              m('path', {
                d: 'M 0 1 L 7 4 L 0 7 z',
                fill: 'var(--pf-color-warning, #d89535)',
              }),
            ),
          ),
          // Axis labels
          m(
            'text.pf-pytorch-cudagraph__axis-label',
            {'x': leftPad, 'y': 15, 'text-anchor': 'start'},
            Duration.humanise(layout.windowStartNs),
          ),
          m(
            'text.pf-pytorch-cudagraph__axis-label',
            {'x': svgWidth - rightPad, 'y': 15, 'text-anchor': 'end'},
            Duration.humanise(layout.windowEndNs),
          ),
          // Stream swimlanes
          layout.streams.map((streamId, laneIdx) => {
            const laneY = topPad + laneIdx * laneHeight;
            return m(
              'g',
              {key: `lane-${streamId}`},
              m('rect.pf-pytorch-cudagraph__lane-bg', {
                x: leftPad,
                y: laneY + 2,
                width: plotWidth,
                height: laneHeight - 4,
                rx: 4,
              }),
              m(
                'text.pf-pytorch-cudagraph__lane-label',
                {
                  'x': leftPad - 8,
                  'y': laneY + laneHeight / 2 + 4,
                  'text-anchor': 'end',
                },
                `Stream ${streamId}`,
              ),
            );
          }),
          // Clipped plot region for dependency edges and nodes
          m(
            'g',
            {'clip-path': `url(#pf-cg-plot-clip-${graph.graphId})`},
            // Dependency edges
            layout.edges.map((edge) => {
              const x1 = xForPct(edge.x1Pct);
              const y1 = yForLane(edge.lane1) + nodeHeight / 2;
              const x2 = Math.max(x1 + 2, xForPct(edge.x2Pct));
              const y2 = yForLane(edge.lane2) + nodeHeight / 2;
              const dx = Math.max(12, (x2 - x1) * 0.45);
              const d =
                edge.lane1 === edge.lane2
                  ? `M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)}`
                  : `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${(x1 + dx).toFixed(1)} ${y1.toFixed(1)}, ${(x2 - dx).toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
              return m('path.pf-pytorch-cudagraph__edge', {
                'key': `${edge.fromKey}->${edge.toKey}`,
                'd': d,
                'className': [
                  edge.critical ? 'pf-pytorch-cudagraph__edge--critical' : '',
                  edge.crossStream ? 'pf-pytorch-cudagraph__edge--cross' : '',
                  !edge.explicit ? 'pf-pytorch-cudagraph__edge--inferred' : '',
                ]
                  .filter(Boolean)
                  .join(' '),
                'marker-end': edge.critical
                  ? `url(#pf-cg-arrow-crit-${graph.graphId})`
                  : `url(#pf-cg-arrow-${graph.graphId})`,
              });
            }),
            // Nodes and LOD clusters
            layout.items.map((item) => {
              const x = xForPct(item.xPct);
              const w = Math.max(
                item.kind === 'cluster' ? 14 : 6,
                (item.widthPct / 100) * plotWidth,
              );
              const y = yForLane(item.laneIndex);
              const isSelected =
                selectedNode !== undefined &&
                item.nodeIds.includes(selectedNode.nodeId);
              const label =
                item.kind === 'cluster'
                  ? `+${item.count} kernels (${Duration.humanise(item.durationNs)})`
                  : `#${item.node!.nodeId} ${item.node!.name} (${Duration.humanise(item.durationNs)})`;
              return m(
                'g.pf-pytorch-cudagraph__item',
                {
                  'key': item.key,
                  'role': 'button',
                  'aria-label': label,
                  'className': [
                    item.kind === 'cluster'
                      ? 'pf-pytorch-cudagraph__item--cluster'
                      : 'pf-pytorch-cudagraph__item--node',
                    item.critical ? 'pf-pytorch-cudagraph__item--critical' : '',
                    item.collective
                      ? 'pf-pytorch-cudagraph__item--collective'
                      : '',
                    isSelected ? 'pf-pytorch-cudagraph__item--selected' : '',
                  ]
                    .filter(Boolean)
                    .join(' '),
                  'onclick': () => {
                    if (item.kind === 'cluster') {
                      // Zoom directly into the cluster's time span.
                      const startPct =
                        (Number(item.startOffsetNs) /
                          Number(layout.replayDurationNs)) *
                        100;
                      const endPct =
                        (Number(item.endOffsetNs) /
                          Number(layout.replayDurationNs)) *
                        100;
                      const pad = Math.max(1, (endPct - startPct) * 0.25);
                      state.windowStartPct = Math.max(0, startPct - pad);
                      state.windowEndPct = Math.min(
                        100,
                        Math.max(state.windowStartPct + 0.5, endPct + pad),
                      );
                      if (item.node) state.selectedNodeId = item.node.nodeId;
                    } else if (item.node) {
                      state.selectedNodeId = item.node.nodeId;
                    }
                  },
                },
                m('title', label),
                m('rect', {
                  x: x.toFixed(1),
                  y: y.toFixed(1),
                  width: w.toFixed(1),
                  height: nodeHeight,
                  rx: 4,
                }),
                w >= 34 &&
                  m(
                    'text.pf-pytorch-cudagraph__node-label',
                    {
                      x: (x + 5).toFixed(1),
                      y: (y + 15).toFixed(1),
                    },
                    item.kind === 'cluster'
                      ? `+${item.count}`
                      : item.node!.name.slice(
                          0,
                          Math.max(3, Math.floor((w - 8) / 6.5)),
                        ),
                  ),
              );
            }),
          ),
        ),
      ),
      m(
        '.pf-pytorch-cudagraph__legend',
        m(
          'span',
          m('i.pf-pytorch-cudagraph__swatch--compute'),
          'Compute kernel',
        ),
        m(
          'span',
          m('i.pf-pytorch-cudagraph__swatch--collective'),
          'Collective kernel (NCCL/RCCL)',
        ),
        m(
          'span',
          m('i.pf-pytorch-cudagraph__swatch--critical'),
          'Critical path',
        ),
        m(
          'span',
          m('i.pf-pytorch-cudagraph__swatch--cluster'),
          'Clustered kernels (click to zoom)',
        ),
        m('span.pf-pytorch-cudagraph__keyhint', 'W/S zoom · A/D pan'),
      ),
      selectedNode !== undefined &&
        this.renderNodeInspector(host, graph, layout, selectedNode, state),
    );
  }

  private renderGraphAggregateSummary(
    host: ViewHost,
    graph: CudaGraphSummary,
    graphKindLabel: 'CUDA' | 'HIP' = 'CUDA',
  ): m.Children {
    return [
      m(
        '.pf-pytorch-session-details',
        sessionFact('Graph ID', m('code', `Graph #${graph.graphId}`)),
        sessionFact('Graph replays', graph.replayCount.toLocaleString()),
        sessionFact(
          'Kernels per replay',
          `${graph.nodeCount.toLocaleString()} across ${graph.streamCount.toLocaleString()} ${graph.streamCount === 1 ? 'stream' : 'streams'}`,
        ),
        sessionFact(
          'Mean replay window',
          `${Duration.humanise(graph.meanReplayDuration)} (min ${Duration.humanise(graph.minReplayDuration)} · max ${Duration.humanise(graph.maxReplayDuration)})`,
        ),
        sessionFact(
          'Replay percentiles',
          `P50 ${Duration.humanise(graph.p50ReplayDuration ?? graph.meanReplayDuration)} · P90 ${Duration.humanise(graph.p90ReplayDuration ?? graph.meanReplayDuration)} · P95 ${Duration.humanise(graph.p95ReplayDuration ?? graph.maxReplayDuration)} · P99 ${Duration.humanise(graph.p99ReplayDuration ?? graph.maxReplayDuration)}`,
        ),
        sessionFact(
          'Dependency edges',
          graph.hasExplicitDependencies
            ? `Explicit DAG (${graph.explicitEdgeCount.toLocaleString()} recorded edges)`
            : 'Stream & launch order (inter-kernel dependency edges not recorded in trace)',
        ),
      ),
      m(CallInstancesSection, {
        state: this.state.part(graph.graphId).part('replays'),
        host,
        kind: 'graph',
        name: `Graph #${graph.graphId}`,
        totalCount: graph.replayCount,
        meanDuration: graph.meanReplayDuration,
        sampleId: graph.nodes[0]?.id ?? 0,
        sampleTs: graph.sampleReplayStart,
        sampleDuration: graph.sampleReplayDuration,
        instances: graph.replays,
        renderInstanceDetails: () =>
          this.renderGraphExplorer(host, graph, graphKindLabel),
      }),
    ];
  }

  private renderNodeInspector(
    host: ViewHost,
    graph: CudaGraphSummary,
    layout: CudaGraphLayout,
    node: CudaGraphNode,
    state: GraphViewState,
  ): m.Children {
    const preds = layout.predecessorsByNode.get(node.nodeId) ?? [];
    const succs = layout.successorsByNode.get(node.nodeId) ?? [];
    const nodeById = new Map(graph.nodes.map((n) => [n.nodeId, n]));
    const isCrit = layout.criticalNodeIds.has(node.nodeId);

    const selectNeighbor = (targetNodeId: number) => {
      state.selectedNodeId = targetNodeId;
      const target = nodeById.get(targetNodeId);
      if (target && layout.replayDurationNs > 0n) {
        const sOff = BigInt(target.ts) - BigInt(graph.sampleReplayStart);
        const pct = (Number(sOff) / Number(layout.replayDurationNs)) * 100;
        if (pct < state.windowStartPct || pct > state.windowEndPct) {
          const span = state.windowEndPct - state.windowStartPct;
          state.windowStartPct = Math.max(
            0,
            Math.min(100 - span, pct - span / 2),
          );
          state.windowEndPct = state.windowStartPct + span;
        }
      }
    };

    return m(
      '.pf-pytorch-cudagraph__inspector',
      m(
        '.pf-pytorch-cudagraph__inspector-header',
        m(
          '.pf-pytorch-cudagraph__inspector-title',
          m('strong', `Node #${node.nodeId}`),
          renderCopyableKernelName(node.name),
          isCrit &&
            m(
              'span.pf-pytorch-rank-badge.pf-pytorch-rank-badge--straggler',
              'Critical path',
            ),
        ),
        m(Button, {
          label: host.live ? 'Open in timeline' : host.linked ? 'Open in Agent Profiler' : 'Copy event ID',
          icon: eventLinkIcon(host),
          compact: true,
          variant: ButtonVariant.Outlined,
          onclick: () => {
            host.open({id: node.id, start: node.ts, end: Time.add(node.ts, node.duration), margin: 0.15});
          },
        }),
      ),
      m(
        '.pf-pytorch-session-details',
        sessionFact('Stream', `Stream ${node.stream}`),
        sessionFact('Replay duration', Duration.humanise(node.duration)),
        sessionFact(
          'Total across replays',
          `${Duration.humanise(node.totalDuration)} (${node.callCount.toLocaleString()} ${node.callCount === 1 ? 'replay' : 'replays'})`,
        ),
        ...(node.callCount > 1
          ? [
              sessionFact(
                'Replay percentiles',
                `Mean ${Duration.humanise(node.totalDuration / BigInt(node.callCount))} · P50 ${Duration.humanise(node.p50Duration ?? node.duration)} · P90 ${Duration.humanise(node.p90Duration ?? node.duration)} · P99 ${Duration.humanise(node.p99Duration ?? node.duration)}`,
              ),
            ]
          : []),
        sessionFact(
          'Waits on (predecessors)',
          preds.length === 0
            ? 'Entry node (none)'
            : m(
                '.pf-pytorch-cudagraph__neighbors',
                preds.slice(0, 8).map((pId) => {
                  const pNode = nodeById.get(pId);
                  return m(Button, {
                    key: pId,
                    label: pNode
                      ? `#${pId} ${shortKernelLabel(pNode.name)}`
                      : `Node #${pId}`,
                    title: pNode ? `#${pId} ${pNode.name}` : `Node #${pId}`,
                    compact: true,
                    variant: ButtonVariant.Minimal,
                    onclick: () => selectNeighbor(pId),
                  });
                }),
              ),
        ),
        sessionFact(
          'Unblocks (successors)',
          succs.length === 0
            ? 'Terminal node (none)'
            : m(
                '.pf-pytorch-cudagraph__neighbors',
                succs.slice(0, 8).map((sId) => {
                  const sNode = nodeById.get(sId);
                  return m(Button, {
                    key: sId,
                    label: sNode
                      ? `#${sId} ${shortKernelLabel(sNode.name)}`
                      : `Node #${sId}`,
                    title: sNode ? `#${sId} ${sNode.name}` : `Node #${sId}`,
                    compact: true,
                    variant: ButtonVariant.Minimal,
                    onclick: () => selectNeighbor(sId),
                  });
                }),
              ),
        ),
      ),
    );
  }

  view({
    attrs: {
      host,
      graphs,
      deviceKernelTime,
      defaultLimit,
      graphKindLabel = 'CUDA',
    },
  }: m.CVnode<CudaGraphSectionAttrs>) {
    if (graphs.length === 0) return null;
    const visibleGraphs =
      defaultLimit !== undefined && !this.table.showAll
        ? graphs.slice(0, defaultLimit)
        : graphs;
    return m(
      '.pf-pytorch-cudagraph-section',
      m(
        'table.pf-pytorch-session-table.pf-pytorch-cudagraph-table',
        m(
          'thead',
          m(
            'tr',
            m('th', {'data-label': 'Graph'}, 'Graph'),
            m('th', {'data-label': 'Replays'}, 'Replays'),
            m('th', {'data-label': 'Kernels / replay'}, 'Kernels / replay'),
            m('th', {'data-label': 'Streams'}, 'Streams'),
            m('th', {'data-label': 'Mean replay'}, 'Mean replay'),
            m('th', {'data-label': 'P90 replay'}, 'P90 replay'),
            m('th', {'data-label': 'P99 replay'}, 'P99 replay'),
            m('th', {'data-label': 'Total device time'}, 'Total device time'),
            m('th', {'data-label': 'Compute share'}, 'Compute share'),
          ),
        ),
        m(
          'tbody',
          visibleGraphs.flatMap((graph) => {
            const isExpanded = this.table.open.has(graph.graphId);
            const p90Replay =
              graph.p90ReplayDuration ?? graph.meanReplayDuration;
            const p99Replay =
              graph.p99ReplayDuration ?? graph.maxReplayDuration;
            const toggle = () => {
              this.table.open.toggle(graph.graphId);
            };
            return [
              m(
                'tr.pf-pytorch-session-row.pf-pytorch-cudagraph-row',
                {
                  key: `cg-${graph.graphId}`,
                  className: isExpanded
                    ? 'pf-pytorch-session-row--expanded'
                    : undefined,
                  ...disclosureRow(isExpanded, toggle),
                },
                m(
                  'td.pf-pytorch-session-name',
                  {'data-label': 'Graph'},
                  disclosureToggle(
                    isExpanded,
                    `${isExpanded ? 'Hide' : 'Show'} ${graphKindLabel} Graph #${graph.graphId}`,
                    toggle,
                    {label: `Graph #${graph.graphId}`},
                  ),
                ),
                m(
                  'td',
                  {'data-label': 'Replays'},
                  graph.replayCount.toLocaleString(),
                ),
                m(
                  'td',
                  {'data-label': 'Kernels / replay'},
                  graph.nodeCount.toLocaleString(),
                ),
                m(
                  'td',
                  {'data-label': 'Streams'},
                  graph.streamCount.toLocaleString(),
                ),
                m(
                  'td',
                  {'data-label': 'Mean replay'},
                  Duration.humanise(graph.meanReplayDuration),
                ),
                m(
                  'td',
                  {'data-label': 'P90 replay'},
                  Duration.humanise(p90Replay),
                ),
                m(
                  'td',
                  {'data-label': 'P99 replay'},
                  Duration.humanise(p99Replay),
                ),
                m(
                  'td',
                  {'data-label': 'Total device time'},
                  Duration.humanise(graph.totalDuration),
                ),
                m(
                  'td',
                  {'data-label': 'Compute share'},
                  shareBar(
                    graph.totalDuration,
                    deviceKernelTime,
                    `Share of device kernel time executed inside this ${graphKindLabel} graph`,
                  ),
                ),
              ),
              ...(isExpanded
                ? [
                    m(
                      'tr.pf-pytorch-session-expanded.pf-pytorch-cudagraph-expanded',
                      {key: `cg-${graph.graphId}:expanded`},
                      m(
                        'td',
                        {colSpan: 9},
                        this.renderGraphAggregateSummary(
                          host,
                          graph,
                          graphKindLabel,
                        ),
                      ),
                    ),
                  ]
                : []),
            ];
          }),
        ),
      ),
      defaultLimit !== undefined &&
        graphs.length > defaultLimit &&
        m(
          '.pf-pytorch-function__more',
          m(Button, {
            label: this.table.showAll
              ? `Show top ${defaultLimit} graphs`
              : `Show all ${graphs.length.toLocaleString()} graphs`,
            onclick: () => {
              this.table.showAll = !this.table.showAll;
            },
          }),
        ),
    );
  }
}
