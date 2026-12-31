// SPDX-License-Identifier: Apache-2.0
import {Recorder} from './tracer.ts';
import {randomFlowId} from './tracks.ts';

// Pi's models.* calls bypass executeTool. Their lifecycle is published in
// codemode details.calls; ordinary tools are recorded exclusively by hooks.
//
// Fast classifier calls often finish between snapshots, so a call first seen
// completed has no observed running snapshot and no measurable start. Those
// calls are recorded as zero-length slices marked start_not_recorded rather
// than dropped: the outcome, model identity, and usage are real observations,
// only the interval is unknown. Calls seen running keep a deferred slice so
// the BEGIN can carry the original start timestamp when the call completes.
const MAX_OBSERVED_CALLS = 4096;
const MAX_JSON_CHARS = 4096;
const MAX_STRING_CHARS = 500;
const MAX_QUESTIONS = 32;

type Annotations = Record<string, string | number | boolean>;

function ownValue(value: unknown, key: string): unknown {
  if (!value || typeof value !== 'object') return undefined;
  try {return Object.getOwnPropertyDescriptor(value, key)?.value;} catch {return undefined;}
}

function field(value: unknown, key: string, captureContents: boolean): unknown {
  if (!value || typeof value !== 'object') return undefined;
  return captureContents ? (value as Record<string, unknown>)[key] : ownValue(value, key);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function boundedString(value: unknown, limit = MAX_STRING_CHARS): string | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  return value.length > limit ? value.slice(0, limit) : value;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Model identity from any shape Pi publishes: an args string
 * "provider/model", a model object, or provider/id fields on the call or
 * its result. Returns provider/model only when both are nonempty. */
export function parseModelIdentity(call: unknown, captureContents = true): {provider: string; model: string} | undefined {
  const args = field(call, 'args', captureContents);
  const candidates: unknown[] = [args, field(call, 'model', captureContents), call];
  const result = field(call, 'result', captureContents);
  if (isRecord(result)) candidates.push(result, field(result, 'model', captureContents));
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      const parts = candidate.length <= 400 ? candidate.split('/') : [];
      if (parts.length >= 2 && parts[0] && parts.slice(1).join('/')) {
        return {provider: parts[0]!, model: parts.slice(1).join('/')};
      }
      continue;
    }
    if (!isRecord(candidate)) continue;
    const provider = boundedString(candidate['provider'], 200);
    const model = candidate['model'];
    if (isRecord(model)) {
      const modelProvider = boundedString(model['provider'], 200) ?? provider;
      const id = boundedString(model['id'] ?? model['name'], 200);
      if (modelProvider && id) return {provider: modelProvider, model: id};
    }
    if (typeof model === 'string') {
      if (provider) return {provider, model};
      const identity = parseModelIdentity(model, captureContents);
      if (identity) return identity;
    }
    const id = boundedString(candidate['id'] ?? candidate['modelId'], 200);
    if (provider && id) return {provider, model: id};
  }
  return undefined;
}

function boundedJson(value: unknown): {json: string; truncated: boolean} | undefined {
  let json: string;
  try {json = JSON.stringify(value) ?? '';} catch {return undefined;}
  if (json.length > MAX_JSON_CHARS) return {json: json.slice(0, MAX_JSON_CHARS), truncated: true};
  return {json, truncated: false};
}

/** Question definitions are script content: only recorded when content
 * capture is on, and only as ids/types plus bounded instructions/criteria. */
export function classifierQuestions(call: unknown, captureContents = true): Annotations {
  const args = field(call, 'args', captureContents);
  if (!isRecord(args)) return {};
  const questions = args['questions'];
  if (!isRecord(questions)) return {};
  const ids = Object.keys(questions).slice(0, MAX_QUESTIONS);
  const out: Annotations = {question_count: Object.keys(questions).length};
  if (ids.length > 0) out['question_ids'] = ids.map(id => id.slice(0, 64)).join(',');
  const definitions: Record<string, unknown> = {};
  for (const id of ids) {
    const question = questions[id];
    if (!isRecord(question)) continue;
    definitions[id] = {
      type: typeof question['type'] === 'string' ? question['type'] : undefined,
      ...(typeof question['instructions'] === 'string' ? {instructions: question['instructions']} : {}),
      ...(isRecord(question['criteria']) || Array.isArray(question['criteria']) ? {criteria: question['criteria']} : {}),
    };
  }
  const encoded = boundedJson(definitions);
  if (encoded) {
    out['classifier_questions'] = encoded.json;
    if (encoded.truncated) out['classifier_questions_truncated'] = true;
  }
  return out;
}

function answerSummary(answer: unknown): Record<string, unknown> | undefined {
  if (!isRecord(answer)) return undefined;
  const summary: Record<string, unknown> = {};
  if (typeof answer['type'] === 'string') summary['type'] = answer['type'];
  if (typeof answer['choice'] === 'string') summary['choice'] = answer['choice'];
  if (finiteNumber(answer['probability']) !== undefined) summary['probability'] = answer['probability'];
  if (finiteNumber(answer['score']) !== undefined) summary['score'] = answer['score'];
  if (finiteNumber(answer['confidence']) !== undefined) summary['confidence'] = answer['confidence'];
  if (isRecord(answer['probabilities'])) summary['probabilities'] = answer['probabilities'];
  return Object.keys(summary).length > 0 ? summary : undefined;
}

/** The ClassifierResult / image result shape from codemode.md, looked for on
 * the call's result, output, or the call itself so a snapshot that embeds
 * the result directly is still understood. Unknown shapes yield no outcome
 * annotations rather than invented values. */
export function modelCallOutcome(call: unknown, name: string, status: string, captureContents = true): Annotations {
  const sources: unknown[] = [];
  for (const key of ['result', 'output', 'response']) {
    const value = field(call, key, captureContents);
    if (value !== undefined) sources.push(value);
  }
  sources.push(call);
  const out: Annotations = {};
  for (const source of sources) {
    if (!isRecord(source)) continue;
    const stopReason = boundedString(source['stopReason'] ?? source['stop_reason'], 32);
    if (stopReason && out['stop_reason'] === undefined) out['stop_reason'] = stopReason;
    if (captureContents) {
      const error = boundedString(source['errorMessage'] ?? source['error_message'] ??
        (typeof source['error'] === 'string' ? source['error'] : undefined));
      if (error && out['error_message'] === undefined) out['error_message'] = error;
    }
    const responseId = boundedString(source['responseId'] ?? source['response_id'], 200);
    if (responseId && out['response_id'] === undefined) out['response_id'] = responseId;
    const requestId = boundedString(source['requestId'] ?? source['request_id'], 200);
    if (requestId && out['request_id'] === undefined) out['request_id'] = requestId;
    const traceId = boundedString(source['traceId'] ?? source['trace_id'], 200);
    if (traceId && out['trace_id'] === undefined) out['trace_id'] = traceId;
    const durationMs = finiteNumber(source['durationMs'] ?? source['duration_ms']);
    if (durationMs !== undefined && durationMs >= 0 && out['reported_duration_ms'] === undefined) {
      out['reported_duration_ms'] = durationMs;
    }
    const usage = source['usage'];
    if (isRecord(usage)) {
      const input = finiteNumber(usage['input']);
      const output = finiteNumber(usage['output']);
      const total = finiteNumber(usage['totalTokens'] ?? usage['total']);
      if (input !== undefined && out['input_tokens'] === undefined) out['input_tokens'] = input;
      if (output !== undefined && out['output_tokens'] === undefined) out['output_tokens'] = output;
      if (total !== undefined && out['total_tokens'] === undefined) out['total_tokens'] = total;
      const cost = usage['cost'];
      if (isRecord(cost)) {
        for (const [src, dst] of [
          ['total', 'cost_usd'],
          ['input', 'cost_input_usd'],
          ['output', 'cost_output_usd'],
          ['cacheRead', 'cost_cache_read_usd'],
          ['cacheWrite', 'cost_cache_write_usd'],
        ] as const) {
          const val = finiteNumber(cost[src]);
          if (val !== undefined && val >= 0 && out[dst] === undefined) out[dst] = val;
        }
      } else {
        const totalCost = finiteNumber(cost);
        if (totalCost !== undefined && totalCost >= 0 && out['cost_usd'] === undefined) out['cost_usd'] = totalCost;
      }
    }
    if (name === 'models.classify' && captureContents) {
      const answers = source['answers'];
      if (isRecord(answers) && out['classifier_answers'] === undefined) {
        const summary: Record<string, unknown> = {};
        for (const id of Object.keys(answers).slice(0, MAX_QUESTIONS)) {
          const parsed = answerSummary(answers[id]);
          if (parsed) summary[id] = parsed;
        }
        const encoded = boundedJson(summary);
        if (encoded) {
          out['classifier_answers'] = encoded.json;
          if (encoded.truncated) out['classifier_answers_truncated'] = true;
        }
      }
    }
    if (name === 'models.generateImages' && Array.isArray(source['output']) && out['output_count'] === undefined) {
      out['output_count'] = source['output'].length;
    }
    if (Object.keys(out).length > 0 && stopReason !== undefined) break;
  }
  if (out['stop_reason'] === undefined) {
    out['stop_reason'] = status === 'ok' ? 'stop' : status === 'error' ? 'error' : status === 'cancelled' ? 'aborted' : status;
  }
  return out;
}

interface ObservedCall {
  span: number | null;
  seenRunning: boolean;
}

export class CodemodeCalls {
  private readonly scripts = new Map<string, Map<string, ObservedCall>>();

  observe(recorder: Recorder, parentId: string, parentSpan: number,
          result: unknown, final = false, captureContents = true): void {
    const details = captureContents ? (result as {details?: unknown} | undefined)?.details : ownValue(result, 'details');
    const calls = captureContents ? (details as {calls?: unknown} | undefined)?.calls : ownValue(details, 'calls');
    let observed = this.scripts.get(parentId);
    if (Array.isArray(calls)) {
      if (!observed) this.scripts.set(parentId, observed = new Map());
      for (let i = 0, limit = captureContents ? calls.length : Math.min(calls.length, MAX_OBSERVED_CALLS); i < limit; i++) {
        const call = captureContents ? calls[i] : ownValue(calls, String(i));
        if (!call || typeof call !== 'object') continue;
        const id = field(call, 'id', captureContents);
        const name = field(call, 'name', captureContents);
        const status = field(call, 'status', captureContents);
        if (typeof id !== 'string' || !['models.classify', 'models.generateImages'].includes(name as string) ||
            !['running', 'ok', 'error', 'cancelled'].includes(status as string)) continue;
        const existing = observed.get(id);
        if (existing && existing.span === null) continue; // Already closed; snapshots repeat.
        const identity = parseModelIdentity(call, captureContents);
        const modelKind = name === 'models.classify' ? 'classifier' : 'image';
        if (status === 'running') {
          if (final || existing) continue;
          if (observed.size >= MAX_OBSERVED_CALLS) continue;
          const tracks = recorder.trackSet();
          if (!tracks) continue;
          const flow = randomFlowId(tracks.used);
          recorder.addBeginFlow(parentSpan, flow);
          const annotations: Annotations = {
            parent_call_id: parentId, timing: 'codemode-lifecycle', model_kind: modelKind,
            ...(identity ? {provider: identity.provider, model: identity.model} : {}),
          };
          if (captureContents) {
            Object.assign(annotations, classifierQuestions(call));
            const args = field(call, 'args', captureContents);
            if (isRecord(args) && Array.isArray(args['images'])) annotations['image_count'] = args['images'].length;
            else if (isRecord(args) && Array.isArray(args['input'])) {
              annotations['image_count'] = args['input'].filter(item => isRecord(item) && item['type'] === 'image').length;
            }
          }
          const span = recorder.beginToolSlice(id, name as string, undefined, [flow], {
            kind: 'model-call', deferBegin: true, annotations,
          });
          if (span === null) continue;
          observed.set(id, {span, seenRunning: true});
          continue;
        }
        // Terminal snapshot: close a running call, or record a call first
        // seen completed with no fabricated start timestamp.
        let outcome: Annotations = {};
        try { outcome = modelCallOutcome(call, name as string, status as string, captureContents); } catch { /* A hostile snapshot must not drop the call itself. */ }
        const endAnnotations: Annotations = {
          status: String(status), is_error: status !== 'ok', ...outcome,
        };
        if (existing?.span !== null && existing?.span !== undefined) {
          recorder.emitEnd(existing.span, endAnnotations);
          observed.set(id, {span: null, seenRunning: existing.seenRunning});
          continue;
        }
        if (observed.size >= MAX_OBSERVED_CALLS) continue;
        const requestAnnotations: Annotations = {};
        if (captureContents) {
          Object.assign(requestAnnotations, classifierQuestions(call, captureContents));
          const requestArgs = field(call, 'args', captureContents);
          if (isRecord(requestArgs) && Array.isArray(requestArgs['images'])) requestAnnotations['image_count'] = requestArgs['images'].length;
          else if (isRecord(requestArgs) && Array.isArray(requestArgs['input'])) {
            requestAnnotations['image_count'] = requestArgs['input'].filter(item => isRecord(item) && item['type'] === 'image').length;
          }
        }
        if (this.recordCompletedOnly(recorder, parentId, parentSpan, id, name as string, modelKind, identity, requestAnnotations, endAnnotations, final, status as string)) {
          observed.set(id, {span: null, seenRunning: false});
        }
      }
    }
    if (final && observed) {
      for (const entry of observed.values()) {
        if (entry.span !== null) recorder.emitEnd(entry.span, {incomplete: true, status: 'interrupted'});
      }
      this.scripts.delete(parentId);
    }
  }

  private recordCompletedOnly(recorder: Recorder, parentId: string, parentSpan: number,
      id: string, name: string, modelKind: string,
      identity: {provider: string; model: string} | undefined,
      requestAnnotations: Annotations,
      endAnnotations: Annotations, final: boolean, status: string): boolean {
    const tracks = recorder.trackSet();
    if (!tracks) return false;
    const flow = randomFlowId(tracks.used);
    recorder.addBeginFlow(parentSpan, flow);
    const span = recorder.beginToolSlice(id, name, undefined, [flow], {
      kind: 'model-call',
      annotations: {
        parent_call_id: parentId, timing: 'codemode-lifecycle', model_kind: modelKind,
        start_not_recorded: true, ...requestAnnotations,
        ...(identity ? {provider: identity.provider, model: identity.model} : {}),
      },
    });
    if (span === null) return false;
    recorder.emitEnd(span, final && status === 'running'
      ? {...endAnnotations, incomplete: true, status: 'interrupted', stop_reason: 'aborted'}
      : endAnnotations);
    return true;
  }

  clear(): void { this.scripts.clear(); }
}
