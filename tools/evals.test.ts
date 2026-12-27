// SPDX-License-Identifier: Apache-2.0
// Checks the cases in ai/evals without running an agent: they load, and the answers
// they expect still match the recordings.
import {expect, test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, join, resolve} from 'node:path';
import {packTar} from './tar.ts';

const ROOT = resolve(import.meta.dir, '..');
const EVALS = join(ROOT, 'ai/evals');
const archives = JSON.parse(readFileSync(join(EVALS, 'archives.json'), 'utf8')) as Record<string, string[]>;

interface Grader {
  readonly name: string;
  readonly type: string;
  readonly pattern?: string;
  readonly flags?: string;
  readonly criteria?: string;
  readonly body: string;
}

function read(path: string): {readonly head: any; readonly body: string} {
  const [, head, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(readFileSync(path, 'utf8'))!;
  return {head: Bun.YAML.parse(head!), body: body!};
}

const cases = readdirSync(join(EVALS, 'cases')).sort().map((id) => {
  const {head, body} = read(join(EVALS, 'cases', id, 'prompt.md'));
  const graders: Grader[] = readdirSync(join(EVALS, 'cases', id, 'graders')).sort().map((file) => {
    const grader = read(join(EVALS, 'cases', id, 'graders', file));
    return {...grader.head, name: basename(file, '.md'), body: grader.body};
  });
  return {id, prompt: body, sources: head.files.map((file: {src: string}) => file.src) as string[],
    targets: head.files.map((file: {dst: string}) => file.dst) as string[], graders};
});

test('every eval case has a question, a recording and graders', () => {
  expect(cases.length).toBeGreaterThan(5);
  for (const {id, prompt, sources, targets, graders} of cases) {
    // The question names the files the agent gets.
    for (const target of targets) expect(prompt, id).toContain(`./${target}`);
    for (const source of sources) {
      const archive = /^\{assets\}\/(.*)$/.exec(source)?.[1];
      for (const path of archive === undefined ? [source.replace('{repo}/', '')] : archives[archive]!) {
        expect(existsSync(join(ROOT, path)), `${id}: ${path}`).toBe(true);
      }
    }
    expect(graders.length, id).toBeGreaterThan(0);
    for (const {name, type, pattern, criteria} of graders) {
      expect(type === 'regex' ? pattern : type === 'llm' ? criteria : undefined, `${id}/${name}`).toBeString();
    }
  }
});

const binary = process.env.PERFETTO_TRACE_PROCESSOR;
test.skipIf(binary === undefined)('the expected answers match the recordings', () => {
  const directory = mkdtempSync(join(tmpdir(), 'agentprof-evals-'));
  try {
    for (const {id, sources, graders} of cases) {
      const source = sources[0]!;
      let trace = source.replace('{repo}', ROOT);
      if (source.startsWith('{assets}/')) {
        trace = join(directory, basename(source));
        writeFileSync(trace, packTar(archives[basename(source)]!.map((path) =>
          ({name: basename(path), bytes: readFileSync(join(ROOT, path))}))));
      }
      for (const {name, type, pattern, flags, body} of graders) {
        if (type !== 'regex') continue;
        // A grader for a number says how to get it: one query with one value.
        const sql = /^```sql\n([\s\S]*?)^```$/m.exec(body)?.[1];
        expect(sql, `${id}/${name} needs its query`).toBeString();
        const result = spawnSync(binary!, ['query', '--no-agent', '--quiet', '--add-sql-package', `${ROOT}/stdlib/dev@dev`,
          '--add-sql-package', `${ROOT}/stdlib/org@org`, '-f', '-', trace], {input: sql, encoding: 'utf8', timeout: 60_000});
        expect(result.status, `${id}/${name}: ${result.stderr}`).toBe(0);
        const rows = result.stdout.trim().split('\n').slice(1);
        expect(rows, `${id}/${name}`).toHaveLength(1);
        expect(rows[0]!.replaceAll('"', ''), `${id}/${name}`).toMatch(new RegExp(pattern!, flags));
      }
    }
  } finally {
    rmSync(directory, {recursive: true, force: true});
  }
}, 120_000);
