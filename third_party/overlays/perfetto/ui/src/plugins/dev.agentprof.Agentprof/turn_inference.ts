// SPDX-License-Identifier: Apache-2.0
import {value, type Row} from './profile_format';

/** Adds the inference matched to a model response to its turn event. */
export function addInference(
  event: Row,
  match: Row,
  acceleratorLabels: (spanId: number) => ReadonlyArray<string>,
): void {
  event.inference_steps = match.recorded_steps ?? null;
  event.inference_prefill = match.prefill_steps ?? null;
  event.inference_decode = match.decode_steps ?? null;
  event.inference_prompt_tokens = match.prompt_tokens ?? null;
  event.inference_completion_tokens = match.completion_tokens ?? null;
  event.inference_kv_cached_tokens = match.kv_cached_tokens ?? null;
  event.inference_kv_cache_source = match.kv_cache_source ?? null;
  const spans = new Set(value(match.span_ids).split(',').map(Number));
  event.inference_devices = JSON.stringify([...new Set([...spans].flatMap(acceleratorLabels))]);
  event.inference_span_ids = match.span_ids ?? null;
}
