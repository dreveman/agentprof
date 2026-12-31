// SPDX-License-Identifier: Apache-2.0
// Synthetic fixture: no model calls, credentials, or user content.
import { mkdir, copyFile, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { defaultConfig } from "../packages/pi-tracing/extensions/pi-tracing/config.ts";
import { Recorder } from "../packages/pi-tracing/extensions/pi-tracing/tracer.ts";
import { assistantAnnotations, responseTextAnnotations } from "../packages/pi-tracing/extensions/pi-tracing/annotations.ts";
import {buildTracePacket, buildTrackEvent, framePacket, TRACK_EVENT_INSTANT} from
  "../packages/pi-tracing/extensions/pi-tracing/encoder.ts";
import {convertObservations as convertCodex} from '../packages/codex-tracing/convert.ts';
import {fixture as codexFixture} from '../packages/codex-tracing/fixture.ts';

const outDir = resolve("artifacts/examples");
await mkdir(outDir, { recursive: true });
await writeFile(resolve(outDir, 'codex.pftrace'), convertCodex(codexFixture()).trace);
const config = defaultConfig();
config.sampleHz = 0;
config.finalizeDeadlineMs = 5000;
// Keep recorder retention from deleting named browser fixtures during rebuilds.
const recorder = new Recorder({ config, outDir: resolve(outDir, 'captures'), sessionTag: "example",
  identity: { pid: 1001, processName: "pi-example", labels: ["session:agentprof-example"],
    mainThread: {tid: 1001, name: "pi"} }, machineId: 101 });
recorder.setRunConfiguration({model: "opus-5", provider: "synthetic", effort: "high",
  contextWindowTokens: 200000});
const started = await recorder.start();
if (!started.started) throw new Error(started.message);
const tracks = recorder.trackSet()!;
const pricedRecorder = new Recorder({ config, outDir: resolve(outDir, 'captures'), sessionTag: "priced",
  identity: { pid: 1002, processName: "pi-priced", labels: ["session:agentprof-priced"],
    mainThread: {tid: 1002, name: "pi"} }, machineId: 101 });
pricedRecorder.setRunConfiguration({
  model: "claude-sonnet-4-5", provider: "anthropic", effort: "medium",
  contextWindowTokens: 200000, activeToolCount: 4, sessionLabels: ["baseline"],
  modelCost: {input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75},
});
const pricedStarted = await pricedRecorder.start();
if (!pricedStarted.started) throw new Error(pricedStarted.message);
const pTracks = pricedRecorder.trackSet()!;
// Bun may use a process-relative hrtime epoch. Let it advance before backfilling
// the synthetic run so every encoded timestamp is nonnegative.
await new Promise((resolve) => setTimeout(resolve, 4100));
const base = recorder.captureTimestamp() - 4_000_000_000n;
const at = (ms: number) => base + BigInt(ms) * 1_000_000n;
recorder.recordContextTokens(100, at(0));
const prompt = recorder.beginSlice({cat: "agent", trackUuid: tracks.sessionUuid, name: "prompt", tNs: at(0),
  annotations: {kind: "prompt", text: "Synthetic multi-cycle user request"}})!;
const turn = recorder.beginSlice({cat: "agent", trackUuid: tracks.sessionUuid, name: "turn", tNs: at(0),
  annotations: {"kind": "turn", "index": 0}})!;
const provider = recorder.beginSlice({cat: "llm", trackUuid: tracks.providerUuid, name: "request", tNs: at(0),
  annotations: {"kind": "provider-request", "phase": "response-headers"}})!;
recorder.emitEnd(provider, {"status_code": 200}, at(200));
recorder.emitInstant({cat: "llm", trackUuid: tracks.providerUuid, name: "assistant", tNs: at(600),
  annotations: assistantAnnotations({model: "opus-5", provider: "synthetic", stopReason: "toolUse",
    usage: {input: 100, output: 20, cacheRead: 0}},
  {startNs: at(0), firstUpdateNs: at(250), updates: 4, bytes: 80}, at(600))});
recorder.recordTokenUsage({usage: {input: 100, output: 20, cacheRead: 0}}, at(600));
const first = recorder.beginToolSlice("example-read", "read", at(600), [123n])!;
recorder.emitInstant({cat: "tools", trackUuid: tracks.sessionUuid, name: "tool-preflight", annotations: {"name": "read"}, tNs: at(600) - 1n, flowIds: [123n]});
const second = recorder.beginToolSlice("example-bash", "bash", at(650))!;
recorder.emitEnd(first, {"is_error": false}, at(900));
recorder.emitEnd(second, {"is_error": true}, at(1200));
const child = recorder.beginWorkflowSlice("example-child", "launch subagent", {childSession: "example-child"}, at(1250))!;
recorder.emitEnd(child, undefined, at(1300));
recorder.emitEnd(turn, undefined, at(1500));
const nextTurn = recorder.beginSlice({cat: "agent", trackUuid: tracks.sessionUuid, name: "turn", tNs: at(1500),
  annotations: {"kind": "turn", "index": 1}})!;
recorder.recordContextTokens(260, at(1500));
const secondResponse = recorder.beginSlice({cat: "llm", trackUuid: tracks.responseUuid, name: "response", tNs: at(1500),
  annotations: {"kind": "assistant-message"}})!;
recorder.emitEnd(secondResponse, assistantAnnotations({model: "opus-5", provider: "synthetic", stopReason: "toolUse",
    usage: {input: 180, output: 45, cacheRead: 80}},
  {startNs: at(1500), firstUpdateNs: at(1650), updates: 8, bytes: 160}, at(2200)), at(2200));
recorder.recordTokenUsage({usage: {input: 180, output: 45, cacheRead: 80}}, at(2200));
const third = recorder.beginToolSlice("example-edit", "edit", at(2000))!;
recorder.emitEnd(third, {"is_error": false}, at(2400));
const fourth = recorder.beginToolSlice("example-test", "bash", at(2500))!;
recorder.emitEnd(fourth, {"is_error": false}, at(3000));
recorder.recordContextTokens(400, at(3000));
const thirdResponse = recorder.beginSlice({cat: "llm", trackUuid: tracks.responseUuid, name: "response", tNs: at(3000),
  annotations: {"kind": "assistant-message"}})!;
recorder.emitEnd(thirdResponse, {...assistantAnnotations({model: "opus-5", provider: "synthetic", stopReason: "stop"},
  {startNs: at(3000), firstUpdateNs: at(3100), updates: 3, bytes: 60}, at(3600)),
  ...responseTextAnnotations("All tests pass.\n\n1. Synthetic first fix\n2. Synthetic second fix", true, 40)}, at(3600));
// Missing usage/estimates do not fabricate zero-valued samples.
recorder.recordTokenUsage({}, at(3600));
recorder.recordContextTokens(null, at(3650));
recorder.emitEnd(nextTurn, undefined, at(3700));
recorder.emitEnd(prompt, undefined, at(3700));
// The final pre-compaction estimate can exceed the last sampled gauge value.
const compact = recorder.beginSlice({cat: "session", trackUuid: tracks.compactionUuid,
  name: "compact", tNs: at(3700), annotations: {"kind": "compaction",
    "reason": "threshold", "will_retry": false, "tokens_before": 450}})!;
recorder.recordPeakContextTokens(450);
recorder.invalidateContextTokens(at(3750));
recorder.emitEnd(compact, {"status": "success", "context_after_known": false}, at(3750));
// A later estimate restores the context gauge after the unknown interval.
recorder.recordContextTokens(120, at(3780));
recorder.beginSlice({cat: "agent", trackUuid: tracks.sessionUuid, name: "prompt", tNs: at(3800),
  annotations: {kind: "prompt"}});
// The final tool deliberately remains open to exercise incomplete handling.
recorder.beginToolSlice("example-incomplete", "unfinished", at(3800));
const manifest = await recorder.stop("example");
if (!manifest || manifest.shutdownTruncated) throw new Error("Example trace did not finalize");
const path = resolve(outDir, "synthetic.pftrace");
await copyFile(manifest.path, path);
// A separate fixture with a source clock that has no snapshot exercises the
// import-error indicator and its details page without changing the main example.
const badClock = buildTracePacket({seqId: 0x7ffffffe, machineId: 101,
  timestampNs: manifest.tEndNs, clockId: 64,
  trackEvent: buildTrackEvent({trackUuid: 99999999999n, categories: ["pi.agent"],
    type: TRACK_EVENT_INSTANT, name: "unresolved-clock"})});
await writeFile(resolve(outDir, "import-error.pftrace"),
  Buffer.concat([await readFile(path), framePacket(badClock)]));
console.log(path);

// Priced Pi fixture exercising USD cost totals, 4-way splits, auxiliary
// compaction spend, and the llm.cost_usd timeline counter.
const pBase = pricedRecorder.captureTimestamp() - 2_000_000_000n;
const pAt = (ms: number) => pBase + BigInt(ms) * 1_000_000n;
const pPrompt = pricedRecorder.beginSlice({cat: "agent", trackUuid: pTracks.sessionUuid, name: "prompt", tNs: pAt(0),
  annotations: {kind: "prompt", text: "Synthetic priced run"}})!;
const pMsg1 = pricedRecorder.beginSlice({cat: "llm", trackUuid: pTracks.responseUuid, name: "response", tNs: pAt(50),
  annotations: {kind: "assistant-message"}})!;
const pUsage1 = {
  input: 1000, output: 200, cacheRead: 0, cacheWrite: 2000,
  cost: {input: 0.003, output: 0.003, cacheRead: 0, cacheWrite: 0.0075, total: 0.0135},
};
pricedRecorder.emitEnd(pMsg1, assistantAnnotations({model: "claude-sonnet-4-5", provider: "anthropic", stopReason: "toolUse",
  usage: pUsage1}, {startNs: pAt(50), firstUpdateNs: pAt(200), updates: 4, bytes: 80}, pAt(600)), pAt(600));
pricedRecorder.recordTokenUsage({usage: pUsage1}, pAt(600));
const pTool = pricedRecorder.beginToolSlice("priced-read", "read", pAt(650))!;
pricedRecorder.emitEnd(pTool, {is_error: false}, pAt(720));
const pTool2 = pricedRecorder.beginToolSlice("priced-grep", "grep", pAt(730))!;
pricedRecorder.emitEnd(pTool2, {is_error: false}, pAt(760));
const pTool3 = pricedRecorder.beginToolSlice("priced-edit", "edit", pAt(770))!;
pricedRecorder.emitEnd(pTool3, {is_error: false}, pAt(800));
const pTool4 = pricedRecorder.beginToolSlice("priced-bash", "bash", pAt(810))!;
pricedRecorder.emitEnd(pTool4, {is_error: false}, pAt(840));
const pMsg2 = pricedRecorder.beginSlice({cat: "llm", trackUuid: pTracks.responseUuid, name: "response", tNs: pAt(850),
  annotations: {kind: "assistant-message"}})!;
const pUsage2 = {
  input: 500, output: 300, cacheRead: 2800, cacheWrite: 400,
  cost: {input: 0.0015, output: 0.0045, cacheRead: 0.00084, cacheWrite: 0.0015, total: 0.00834},
};
pricedRecorder.emitEnd(pMsg2, assistantAnnotations({model: "claude-sonnet-4-5", provider: "anthropic", stopReason: "stop",
  usage: pUsage2}, {startNs: pAt(850), firstUpdateNs: pAt(950), updates: 5, bytes: 100}, pAt(1400)), pAt(1400));
pricedRecorder.recordTokenUsage({usage: pUsage2}, pAt(1400));
pricedRecorder.emitEnd(pPrompt, undefined, pAt(1450));
const pCompact = pricedRecorder.beginSlice({cat: "session", trackUuid: pTracks.compactionUuid, name: "compact", tNs: pAt(1500),
  annotations: {kind: "compaction", reason: "threshold", tokens_before: 3700}})!;
pricedRecorder.emitEnd(pCompact, {
  status: "success", tokens_after: 1200,
  cost_usd: 0.004, cost_input_usd: 0.0025, cost_output_usd: 0.0015,
  cost_cache_read_usd: 0, cost_cache_write_usd: 0,
}, pAt(1700));
pricedRecorder.recordTokenUsage({usage: {cost: {total: 0.004}}}, pAt(1700));
const pricedManifest = await pricedRecorder.stop("priced");
if (!pricedManifest || pricedManifest.shutdownTruncated) throw new Error("Priced fixture did not finalize");
const pricedPath = resolve(outDir, "priced.pftrace");
await copyFile(pricedManifest.path, pricedPath);
console.log(pricedPath);
