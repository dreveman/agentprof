// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "bun:test";
import { assistantAnnotations, promptAnnotations, scriptAnnotations, toolArgumentAnnotations, toolOutputAnnotations, toolOutputLimit, responseTextAnnotations, responseTextLimit, MAX_TOOL_OUTPUT_CHARS } from "./annotations.ts";

test('script metadata counts physical lines without treating a final newline as another line', () => {
  expect(scriptAnnotations('JavaScript', 'one\r\n\r\ntwo\r\n')).toEqual({language: 'JavaScript', line_count: 3});
  expect(scriptAnnotations('JavaScript', '')).toEqual({language: 'JavaScript', line_count: 0});
  expect(scriptAnnotations('JavaScript', undefined)).toEqual({language: 'JavaScript'});
  expect(scriptAnnotations('JavaScript', 'one\rtwo')).toEqual({language: 'JavaScript', line_count: 2});
});

test("tool argument metadata records UTF-8 byte counts and keys without values", () => {
  const input = {text: "secret 🌍", count: 42, enabled: false};
  const attrs = toolArgumentAnnotations(input, 'metadata');
  expect(attrs["bytes"]).toBe(new TextEncoder().encode(JSON.stringify(input)).length);
  expect(attrs["keys"]).toEqual(["text", "count", "enabled"]);
  expect(JSON.stringify(attrs)).not.toContain("secret");
  let reads = 0;
  const guarded = {toJSON() {reads++; throw new Error('must not serialize');},
    get secret() {reads++; throw new Error('must not inspect values');}};
  expect(toolArgumentAnnotations(guarded, false)).toEqual({});
  expect(toolArgumentAnnotations(guarded, 'disabled')).toEqual({});
  expect(reads).toBe(0);
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  expect(toolArgumentAnnotations(circular, true)).toEqual({"serializable": false});
});

test("captured tool arguments retain scalar and collection types with bounded content", () => {
  const input = {count: -2, ratio: 1.25, enabled: false, labels: ["a", "b"]};
  expect(toolArgumentAnnotations(input, true)["args"]).toEqual(input);
  const command = 'printf ' + 'x'.repeat(6000);
  expect(toolArgumentAnnotations({command}, true)["args"]).toEqual({command});
  const edit = {path: 'file.ts', oldText: 'old'.repeat(2000), newText: 'new'.repeat(2000)};
  expect(toolArgumentAnnotations(edit, true)["args"]).toEqual(edit);
  const bounded = toolArgumentAnnotations({text: "x".repeat(65531) + "🌍more"}, true);
  expect(bounded["truncated"]).toBe(true);
  expect((bounded["args"] as {text: string}).text).toBe('x'.repeat(65531));
  const sparse = toolArgumentAnnotations([1, null, 2], true);
  expect(sparse["args"]).toEqual([1]);
  expect(sparse["truncated"]).toBe(true);
});

test("tool output limit is 0 unless set to a decimal integer, and stops at the maximum", () => {
  expect(toolOutputLimit(undefined)).toBe(0);
  for (const setting of ["", "  ", "invalid", "-1", "1.5", "1e3", "0x10"]) expect(toolOutputLimit(setting)).toBe(0);
  expect(toolOutputLimit("0")).toBe(0);
  expect(toolOutputLimit(" 4096 ")).toBe(4096);
  expect(toolOutputLimit("1000000")).toBe(MAX_TOOL_OUTPUT_CHARS);
});

test("tool output keeps a bounded start only when content capture is enabled and a limit is set", () => {
  const saved = process.env.AGENTPROF_TOOL_OUTPUT_CHARS;
  try {
    delete process.env.AGENTPROF_TOOL_OUTPUT_CHARS;
    expect(toolOutputAnnotations("result", true)).toEqual({});
    process.env.AGENTPROF_TOOL_OUTPUT_CHARS = "4096";
    expect(toolOutputAnnotations("result", false)).toEqual({});
    expect(toolOutputAnnotations(undefined, true)).toEqual({});
    expect(toolOutputAnnotations("result", true)).toEqual({output: "result"});
    expect(toolOutputAnnotations("x".repeat(4096), true)).toEqual({output: "x".repeat(4096)});
    expect(toolOutputAnnotations("x".repeat(5000), true)).toEqual({output: "x".repeat(4096), output_truncated: true});
  } finally {
    if (saved === undefined) delete process.env.AGENTPROF_TOOL_OUTPUT_CHARS;
    else process.env.AGENTPROF_TOOL_OUTPUT_CHARS = saved;
  }
  expect(toolOutputAnnotations("abc\uD83C\uDF0D", true, 4)).toEqual({output: "abc", output_truncated: true});
  expect(toolOutputAnnotations("abcd", true, 4)).toEqual({output: "abcd"});
  expect(toolOutputAnnotations("result", true, 0)).toEqual({});
});

test("reply text is off by default and keeps a bounded start when set", () => {
  const saved = [process.env.AGENTPROF_RESPONSE_TEXT_CHARS, process.env.AGENTPROF_TOOL_OUTPUT_CHARS];
  try {
    // Tool output being on must not turn replies on.
    process.env.AGENTPROF_TOOL_OUTPUT_CHARS = "4096";
    delete process.env.AGENTPROF_RESPONSE_TEXT_CHARS;
    expect(responseTextLimit()).toBe(0);
    expect(responseTextAnnotations("reply", true)).toEqual({});
    process.env.AGENTPROF_RESPONSE_TEXT_CHARS = "4";
    expect(responseTextLimit()).toBe(4);
    expect(responseTextAnnotations("reply", false)).toEqual({});
    expect(responseTextAnnotations(undefined, true)).toEqual({});
    expect(responseTextAnnotations("", true)).toEqual({text: ""});
    expect(responseTextAnnotations("abcd", true)).toEqual({text: "abcd"});
    expect(responseTextAnnotations("reply", true)).toEqual({text: "repl", text_truncated: true});
    expect(responseTextAnnotations("abc\uD83C\uDF0D", true)).toEqual({text: "abc", text_truncated: true});
  } finally {
    for (const [i, name] of ["AGENTPROF_RESPONSE_TEXT_CHARS", "AGENTPROF_TOOL_OUTPUT_CHARS"].entries()) {
      if (saved[i] === undefined) delete process.env[name];
      else process.env[name] = saved[i];
    }
  }
});

test("prompt capture retains length when disabled and flags bounded text without splitting Unicode", () => {
  expect(promptAnnotations("hello 🌍", false)).toEqual({"length": 8});
  expect(promptAnnotations("hello 🌍", true)).toEqual({"length": 8, "text": "hello 🌍"});
  expect(promptAnnotations(undefined, true)).toEqual({});
  expect(promptAnnotations("", true)).toEqual({"length": 0, "text": ""});
  const long = "x".repeat(65535) + "🌍";
  expect(promptAnnotations(long, true)).toEqual({"length": 65537,
    "text": "x".repeat(65535), "truncated": true});
});

const stream = { startNs: 100n, firstUpdateNs: 120n, updates: 3, bytes: 10 };

test("assistant metadata preserves measured zeroes and omits unknown usage", () => {
  const attrs = assistantAnnotations({ usage: { input: 0, output: 4, cacheRead: -1, cacheWrite: NaN } }, stream, 200n);
  expect(attrs["input_tokens"]).toBe(0);
  expect(attrs["prompt_tokens"]).toBe(0);
  expect(attrs["output_tokens"]).toBe(4);
  expect(attrs["cache_read_tokens"]).toBeUndefined();
  expect(attrs["cache_write_tokens"]).toBeUndefined();
  expect(attrs["total_tokens"]).toBeUndefined();
  expect(attrs["first_content_ns"]).toBe(20);
  expect(attrs["duration_ns"]).toBe(100);
});

test("assistant metadata sums input, cacheRead, and cacheWrite into prompt_tokens", () => {
  const attrs = assistantAnnotations({ usage: { input: 5, cacheRead: 1000, cacheWrite: 200, output: 40 } }, stream, 200n);
  expect(attrs["prompt_tokens"]).toBe(1205);
  expect(attrs["input_tokens"]).toBe(5);
  expect(attrs["cache_read_tokens"]).toBe(1000);
  expect(attrs["cache_write_tokens"]).toBe(200);
});

test("assistant metadata never copies content, headers, errors, or arbitrary fields", () => {
  const attrs = assistantAnnotations({ model: "example", content: "SECRET", errorMessage: "SECRET",
    headers: { authorization: "SECRET" }, usage: { extra: "SECRET", output: "4" } },
    { ...stream, firstUpdateNs: null }, 200n);
  expect(Object.values(attrs)).not.toContain("SECRET");
  expect(attrs["first_content_ns"]).toBeUndefined();
  expect(attrs["output_tokens"]).toBeUndefined();
  expect(attrs["model"]).toBe("example");
});

test('run configuration whitelists bounded metadata and preserves effort off', async () => {
  const {runConfigurationAnnotations} = await import('./annotations.ts');
  expect(runConfigurationAnnotations({model: 'model-a', provider: 'provider-a', effort: 'off',
    contextWindowTokens: 200000})).toEqual({
    'harness': 'pi', 'model': 'model-a',
    'provider': 'provider-a', 'effort': 'off', 'context_window_tokens': 200000,
  });
  expect(runConfigurationAnnotations({model: 'x'.repeat(201), provider: {}, effort: undefined})).toEqual({
    'harness': 'pi',
  });
  expect(runConfigurationAnnotations({contextWindowTokens: 0})).toEqual({'harness': 'pi'});
  expect(runConfigurationAnnotations({sessionLabels: ['codemode', ' sandbox, A ', 'codemode', '', 7]}))
    .toEqual({harness: 'pi', session_labels: ['codemode', 'sandbox, A']});
  expect(runConfigurationAnnotations({sessionLabels: []})).toEqual({harness: 'pi'});
  expect(runConfigurationAnnotations({sessionLabels: ['x'.repeat(101), null]})).toEqual({harness: 'pi'});
  expect(runConfigurationAnnotations({sessionLabels: 'codemode'})).toEqual({harness: 'pi'});
  expect(runConfigurationAnnotations({sessionLabels: Array.from({length: 40}, (_, i) => `label-${i}`)})
    .session_labels).toHaveLength(32);
  expect(runConfigurationAnnotations({
    activeToolCount: 7,
    costRates: {input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75},
  })).toEqual({
    harness: 'pi',
    active_tool_count: 7,
    rate_input_per_mtok: 3,
    rate_output_per_mtok: 15,
    rate_cache_read_per_mtok: 0.3,
    rate_cache_write_per_mtok: 3.75,
  });
  expect(runConfigurationAnnotations({costRates: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}}))
    .toEqual({harness: 'pi'});
});

test('assistant metadata records USD cost components, reasoning, and 1h cache writes', () => {
  const attrs = assistantAnnotations({
    usage: {
      input: 100, output: 50, cacheRead: 1000, cacheWrite: 200,
      cacheWrite1h: 50, reasoning: 20, totalTokens: 1350,
      cost: {input: 0.0003, output: 0.00075, cacheRead: 0.0003, cacheWrite: 0.00075, total: 0.0021},
    },
  }, stream, 200n);
  expect(attrs).toMatchObject({
    cost_usd: 0.0021,
    cost_input_usd: 0.0003,
    cost_output_usd: 0.00075,
    cost_cache_read_usd: 0.0003,
    cost_cache_write_usd: 0.00075,
    cache_write_1h_tokens: 50,
    reasoning_tokens: 20,
  });
  const unpriced = assistantAnnotations({
    usage: {input: 10, output: 5, cost: {total: -1, input: NaN}},
  }, stream, 200n);
  expect(unpriced.cost_usd).toBeUndefined();
  expect(unpriced.cost_input_usd).toBeUndefined();
});
