// SPDX-License-Identifier: Apache-2.0
import {TRACE_PAGES} from '../../core/embedder/agentprof_ui_state';

export type RecordingAgent = 'pi' | 'claude' | 'codex' | 'muse' | 'antigravity';

export interface Example {
  readonly routeId: string;
  readonly commandId: string;
  readonly title: string;
  readonly traceName: string;
  readonly description: string;
  readonly metadata: string;
  readonly icon: string;
  /** Agents in the recording, shown as logos on the front page. */
  readonly harnesses: readonly RecordingAgent[];
  /** Vendor of the accelerator, for recordings with inference data. */
  readonly accelerator?: 'nvidia' | 'amd';
  /** Saved UI state applied when opening this example without an explicit example_state. */
  readonly defaultState?: string;
  /** Saved UI states to link to on the front page: name and label. */
  readonly moments?: ReadonlyArray<readonly [state: string, label: string]>;
}

export const EXAMPLES = {
  endToEnd: {
    routeId: 'glimmer',
    commandId: 'dev.agentprof.Agentprof.OpenEndToEndExample',
    title: 'Open end-to-end inference example',
    traceName: 'glimmer-all-traces',
    description: 'Coding task fixing an LRU cache. Follow the prompt and each response through SGLang prefill and decode to GPU kernels.',
    metadata: 'Pi · Muse Glimmer 1.5 · High effort · SGLang · NVIDIA H100 · 1 session',
    harnesses: ['pi'], accelerator: 'nvidia',
    icon: 'account_tree',
    moments: [['first-response-steps', 'Server steps of a response'], ['slowest-kernel', 'Slowest GPU kernel']],
  },
  comparison: {
    routeId: 'comparison',
    commandId: 'dev.agentprof.Agentprof.OpenComparisonExample',
    title: 'Open Pi vs Claude Code example',
    traceName: 'pi-vs-claude-code',
    description: 'Coding task run with Pi codemode and Claude Code using the same prompt and model.',
    metadata: 'Pi and Claude Code · Anthropic Haiku 5.5 · Thinking off · 2 sessions',
    harnesses: ['pi', 'claude'],
    icon: 'compare_arrows',
    defaultState: 'compare-summary',
  },
  claude: {
    routeId: 'claude',
    commandId: 'dev.agentprof.Agentprof.OpenClaudeExample',
    title: 'Open Claude Code example',
    traceName: 'claude-code-coding',
    description: 'Coding task fixing interval calculations, adding regression tests, and checking the results.',
    metadata: 'Claude Code · Anthropic Haiku 5.5 · Thinking off · 1 session',
    harnesses: ['claude'],
    icon: 'smart_toy',
  },
  codex: {
    routeId: 'codex',
    commandId: 'dev.agentprof.Agentprof.OpenCodexExample',
    title: 'Open Codex example',
    traceName: 'codex-coding',
    description: 'Coding task using scripted tools to inspect files, fix interval calculations, and run regression tests.',
    metadata: 'Codex · OpenAI GPT-6.1-Sol · Low effort · 1 session',
    harnesses: ['codex'],
    icon: 'smart_toy',
  },
  muse: {
    routeId: 'muse', commandId: 'dev.agentprof.Agentprof.OpenMuseExample',
    title: 'Open Muse Code example', traceName: 'muse-code-coding',
    description: 'Coding task fixing interval calculations, adding regression tests, and checking the results.',
    metadata: 'Muse Code · Meta Muse Ember 1.1 · Low effort · 1 session', harnesses: ['muse'], icon: 'smart_toy',
  },
  antigravity: {
    routeId: 'antigravity',
    commandId: 'dev.agentprof.Agentprof.OpenAntigravityExample',
    title: 'Open Antigravity example',
    traceName: 'antigravity-coding',
    description: 'Coding task fixing interval calculations, adding regression tests, and checking the results.',
    metadata: 'Antigravity · Google Gemini 4 Neon · Low effort · 1 session',
    harnesses: ['antigravity'],
    icon: 'smart_toy',
  },
  inference: {
    routeId: 'sglang',
    commandId: 'dev.agentprof.Agentprof.OpenInferenceExample',
    title: 'Open inference serving example',
    traceName: 'TP-0',
    description: 'Explore SGLang scheduler activity, CUDA graph replay, and GPU kernels.',
    metadata: 'SGLang · NVIDIA GeForce RTX 4070 · 1 rank',
    harnesses: [], accelerator: 'nvidia',
    icon: 'developer_board',
  },
  workflow: {
    routeId: '1',
    commandId: 'dev.agentprof.Agentprof.OpenExample',
    title: 'Open workflow example',
    traceName: 'pi-workflow',
    description: 'Coding task with a primary agent, parallel implementation and test workers, and a reviewer.',
    metadata: 'Pi · Anthropic Opus 5.6 · High effort · 4 sessions',
    harnesses: ['pi'],
    icon: 'smart_toy',
  },
  reviewCost: {
    routeId: 'review-cost',
    commandId: 'dev.agentprof.Agentprof.OpenReviewCostExample',
    title: 'Open code-review cost example',
    traceName: 'pi-review-cost',
    description: 'Autonomous Pi code-review optimization cutting cost 75% ($0.1553 → $0.0383) while keeping all baseline findings.',
    metadata: 'Pi · OpenAI GPT-6-Sol · Medium effort · 2 sessions',
    harnesses: ['pi'],
    icon: 'compare_arrows',
    defaultState: 'compare-summary',
  },
} as const satisfies Record<string, Example>;

export function examplesForAgent(agent: RecordingAgent): readonly Example[] {
  return agent === 'pi'
    ? [EXAMPLES.endToEnd, EXAMPLES.comparison]
    : [EXAMPLES[agent]];
}

/** The page an example opens on. */
export function exampleStartRoute(example: Example): string {
  return example.routeId === EXAMPLES.inference.routeId ? '/pytorch' : '/agentprof';
}

/** The page that a link to an example asks for, or its start page if the
 * example doesn't have that page. */
export function requestedExampleRoute(example: Example, hash: string): string {
  const start = exampleStartRoute(example);
  const route = /^#!((?:\/[\w:-]+)+)(?:\?|$)/.exec(hash)?.[1];
  const page = route?.split('/')[1];
  if (route === undefined || page === undefined) return start;
  const isEndToEnd = example.routeId === EXAMPLES.endToEnd.routeId;
  const available = `/${page}` === start || TRACE_PAGES.includes(page) ||
    (page === 'pytorch' && isEndToEnd);
  return available ? route : start;
}
