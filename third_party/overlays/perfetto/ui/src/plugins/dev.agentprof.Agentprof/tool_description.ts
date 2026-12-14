// SPDX-License-Identifier: Apache-2.0

// Argument keys come from the harness; keep the recorded spelling and values.

export interface ModelCallRow {
  provider?: string | null;
  model?: string | null;
  model_kind?: string | null;
  question_ids?: string | null;
  classifier_answers?: string | null;
  stop_reason?: string | null;
  total_tokens?: number | null;
  cost_usd?: number | null;
  output_count?: number | null;
  start_not_recorded?: number | null;
}

function formatProbability(value: unknown): string | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? `p=${value.toFixed(2)}` : undefined;
}

/** One-line summary of a codemode classifier/image-model call: identity,
 * answers with their probabilities, usage, and cost. Answers are present
 * only when content capture was on; identity and usage are metadata. */
export function modelCallDescription(row: ModelCallRow): string | undefined {
  const identity = [row.provider, row.model].filter(part => typeof part === 'string' && part.length > 0).join('/');
  const kind = row.model_kind === 'classifier' ? 'classifier' : row.model_kind === 'image' ? 'image model' : undefined;
  const parts: string[] = [];
  if (identity) parts.push(identity);
  else if (kind) parts.push(kind);
  let answers: Record<string, {type?: string; choice?: string; probability?: number; score?: number; confidence?: number}> = {};
  try { answers = row.classifier_answers ? JSON.parse(row.classifier_answers) : {}; } catch { answers = {}; }
  const summaries = Object.entries(answers).map(([id, answer]) => {
    if (answer.type === 'bool') {
      const probability = formatProbability(answer.probability);
      return probability === undefined ? `${id}: ?` : `${id}: ${answer.probability! >= 0.5 ? 'true' : 'false'} (${probability})`;
    }
    if (answer.type === 'choice') return `${id}: ${answer.choice ?? '?'}${answer.confidence !== undefined ? ` (${formatProbability(answer.confidence)})` : ''}`;
    if (answer.type === 'score') return `${id}: score ${answer.score ?? '?'}${answer.confidence !== undefined ? ` (${formatProbability(answer.confidence)})` : ''}`;
    return id;
  });
  if (summaries.length > 0) parts.push(summaries.join('; '));
  else if (typeof row.question_ids === 'string' && row.question_ids.length > 0) parts.push(`questions: ${row.question_ids}`);
  if (typeof row.output_count === 'number') parts.push(`${row.output_count} image${row.output_count === 1 ? '' : 's'}`);
  if (typeof row.total_tokens === 'number') parts.push(`${row.total_tokens} tokens`);
  if (typeof row.cost_usd === 'number' && row.cost_usd > 0) parts.push(`$${row.cost_usd.toFixed(6)}`);
  if (typeof row.stop_reason === 'string' && row.stop_reason.length > 0 && row.stop_reason !== 'stop') parts.push(row.stop_reason);
  if (row.start_not_recorded) parts.push('start not recorded');
  return parts.length > 0 ? parts.join(' · ') : undefined;
}
/** Cell text and tooltip for the start of a tool result, or undefined when
 * the recording kept no output for the call (AGENTPROF_TOOL_OUTPUT_CHARS). */
export function toolOutputSummary(output: unknown, truncated: boolean): {text: string; title: string} | undefined {
  if (typeof output !== 'string') return undefined;
  return {text: output.trim() || '(empty)',
    title: truncated ? `${output}\n\n(The recording kept only this start of the result.)` : output};
}
export function toolDescription(intent: string | undefined, argumentsJson: string | undefined,
                                script?: {language?: string; lineCount?: number; truncated?: boolean}): string | undefined {
  if (intent?.trim()) return intent.trim();
  const args: Record<string, string> = argumentsJson === undefined ? {} : JSON.parse(argumentsJson);
  if (script) {
    const language = script.language?.trim() || 'Script';
    let lines = script.lineCount;
    let partial = false;
    if (lines === undefined || !Number.isSafeInteger(lines) || lines < 0) {
      const source = args.code ?? args.script;
      if (typeof source !== 'string') return language;
      lines = source.length === 0 ? 0 : source.split(/\r\n|\r|\n/).length - (/[\r\n]$/.test(source) ? 1 : 0);
      partial = script.truncated === true;
    }
    return `${language} · ${partial ? '≥' : ''}${lines} ${lines === 1 ? 'line' : 'lines'}`;
  }
  const text = (...keys: string[]): string | undefined => keys.map(key => args[key])
    .find(value => typeof value === 'string' && value.trim().length > 0);
  const command = text('command', 'cmd');
  if (command) return command;
  const path = text('path', 'file_path', 'file');
  const oldText = text('oldText', 'old_string');
  const newText = text('newText', 'new_string');
  if (oldText || newText) return [path,
    oldText && `− ${oldText}`, newText && `+ ${newText}`].filter(Boolean).join('\n');
  const code = text('code', 'script');
  if (code) return code;
  const pattern = text('pattern');
  if (pattern) return path ? `${pattern} in ${path}` : pattern;
  if (path) {
    const details = ['offset', 'limit'].filter(key => args[key] !== undefined)
      .map(key => `${key} ${args[key]}`);
    const content = text('content');
    return [path, ...details].join(' · ') + (content ? `\n${content}` : '');
  }
  return Object.entries(args).map(([key, value]) => `${key}: ${value}`).join(' · ') || undefined;
}
