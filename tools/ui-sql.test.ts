// SPDX-License-Identifier: Apache-2.0
// The UI may pick columns, filter by ID, sort, and page. Anything that joins
// tables or derives values belongs in a stdlib SQL module.
import {expect, test} from 'bun:test';
import {readdirSync, readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import ts from 'typescript';

const UI = resolve(import.meta.dir, '../third_party/overlays/perfetto/ui/src');
const DIRS = ['agentprof_report', 'core/embedder', 'plugins/dev.agentprof.Agentprof', 'plugins/org.pytorch.PyTorchProfiler'];
// SQL reference text for the assistant, not queries that the UI runs.
const REFERENCE_TEXT = new Set(['intelletto_tools.ts']);

const LOGIC = /\b(JOIN|UNION|INTERSECT|EXCEPT|WITH|CASE|EXISTS|HAVING|GROUP\s+BY|(EXTRACT_ARG|SUM|AVG|MIN|MAX|TOTAL|GROUP_CONCAT)\s*\()/i;
// Counting rows for a pager is fine; any other count is an aggregate.
const COUNT = /\bCOUNT\s*\((?![^)]*\)\s*OVER\s*\(\s*\))/i;
const SOURCE = /\bFROM\s+([\w$]+)/gi;
const MODULE_OBJECT = /^(dev_agentprof|org_pytorch)_/;

function problems(sql: string): string[] {
  const found = [LOGIC, COUNT].flatMap(rule => rule.exec(sql)?.[0] ?? []);
  for (const [, name] of sql.matchAll(SOURCE)) {
    // An interpolated name is checked where it is written out.
    if (!name!.startsWith('$') && !MODULE_OBJECT.test(name!)) found.push(`FROM ${name}`);
  }
  return found;
}

function queries(path: string): {line: number; sql: string}[] {
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
  const found: {line: number; sql: string}[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
      const sql = node.getText();
      if (/\bSELECT\b[\s\S]*\bFROM\b/.test(sql)) {
        found.push({line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, sql});
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

test('UI queries leave joins, aggregates, and derived values to SQL modules', () => {
  const violations: string[] = [];
  let checked = 0;
  for (const dir of DIRS) {
    for (const name of readdirSync(join(UI, dir))) {
      if (!name.endsWith('.ts') || name.endsWith('_unittest.ts') || REFERENCE_TEXT.has(name)) continue;
      for (const {line, sql} of queries(join(UI, dir, name))) {
        checked++;
        const found = problems(sql);
        if (found.length) violations.push(`${dir}/${name}:${line}: ${found.join(', ')}`);
      }
    }
  }
  expect(violations).toEqual([]);
  // Guards the scan itself: both plugins have dozens of queries.
  expect(checked).toBeGreaterThan(40);
});

test('the SQL rule tells logic from selection', () => {
  expect(problems('SELECT *, COUNT(*) OVER () AS total FROM dev_agentprof_turns ORDER BY ts LIMIT 10')).toEqual([]);
  expect(problems('SELECT a FROM org_pytorch_spans WHERE span_id = 1')).toEqual([]);
  expect(problems('SELECT COUNT(*) FROM dev_agentprof_turns')).toHaveLength(1);
  expect(problems('SELECT sum(dur) FROM dev_agentprof_turns')).toHaveLength(1);
  expect(problems('SELECT a FROM dev_agentprof_turns JOIN slice USING (id)')).toHaveLength(1);
  expect(problems('SELECT name FROM slice')).toEqual(['FROM slice']);
  expect(problems('SELECT id FROM _org_pytorch_cpu_slices')).toEqual(['FROM _org_pytorch_cpu_slices']);
});
