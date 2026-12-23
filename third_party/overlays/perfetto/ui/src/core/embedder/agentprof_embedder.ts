// SPDX-License-Identifier: Apache-2.0
import type {Embedder} from './embedder';
import {AgentprofHomePage} from './agentprof_home_page';
import {AGENTPROF_BRAND} from './agentprof_brand';
import {shouldInstallServiceWorker} from './agentprof_open_trace';
import {AgentprofNavigation, AgentprofActions} from './agentprof_topbar';

export class AgentprofEmbedder implements Embedder {
  readonly installServiceWorker = shouldInstallServiceWorker();
  readonly branding = {
    appTitle: 'Agent Profiler',
    sidebarLogo: AGENTPROF_BRAND.src,
    favicon: 'assets/agentprof-icon.svg',
  };
  readonly analyticsId = undefined;
  readonly extensionServer = undefined;
  readonly topbar = {
    navigation: AgentprofNavigation,
    actions: AgentprofActions,
  };
  readonly homePage = AgentprofHomePage;
  // Dependencies bring in SQL results and generic trace-event tracks.
  // Intelletto (plus its LLM gateway, Data Explorer dependency, and the
  // upstream OpenAI/Gemini protocol plugins) powers the assistant that
  // creates custom Overview tabs; it needs a user-configured LLM provider
  // in Settings before it can answer, and makes no model calls on its own.
  readonly defaultPlugins = [
    'dev.perfetto.CoreCommands',
    'dev.perfetto.MultiTraceOpen',
    'dev.perfetto.Timeline',
    'dev.perfetto.FlowEvents',
    'dev.perfetto.TraceInfoPage',
    'dev.perfetto.SettingsPage',
    'dev.perfetto.Thread',
    'dev.perfetto.Sched',
    'dev.perfetto.ProcessSummary',
    'dev.perfetto.CpuFreq',
    'dev.perfetto.LinuxPerf',
    'dev.perfetto.StackSamples',
    'dev.perfetto.CriticalPath',
    'dev.perfetto.TraceProcessorTrack',
    'dev.perfetto.Gpu',
    'dev.perfetto.GpuByProcess',
    'dev.perfetto.Llm',
    'dev.perfetto.DataExplorer',
    'dev.perfetto.LlmProtocolOpenAi',
    'dev.perfetto.LlmProtocolGemini',
    'dev.perfetto.Intelletto',
    'dev.agentprof.Agentprof',
    'org.pytorch.PyTorchProfiler',
  ];
}
