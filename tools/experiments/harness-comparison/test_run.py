# SPDX-License-Identifier: Apache-2.0
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('comparison', Path(__file__).with_name('run.py'))
comparison = importlib.util.module_from_spec(spec)
spec.loader.exec_module(comparison)


class ValidationTest(unittest.TestCase):
    def test_pi_uses_the_catalog_alias_for_the_same_model(self):
        self.assertEqual(comparison.pi_model('claude-haiku-4-5-20251001'), 'claude-haiku-4-5')
        self.assertEqual(comparison.pi_model('other-model'), 'other-model')

    def test_three_variants_rotate_through_every_position(self):
        orders = [comparison.variant_order(comparison.VARIANTS, n, 0) for n in range(1, 4)]
        for position in range(3):
            self.assertEqual({order[position] for order in orders}, set(comparison.VARIANTS))

    def test_script_wrappers_and_nested_executions_count_once(self):
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            calls = [{'toolCallId': 'script', 'toolName': 'codemode'},
                     {'toolCallId': 'read', 'toolName': 'read', 'parentToolCallId': 'script'},
                     {'toolCallId': 'bash', 'toolName': 'bash', 'parentToolCallId': 'script'}]
            (work / 'events.jsonl').write_text(''.join(json.dumps(dict(call, type=kind)) + '\n'
                for kind in ['tool_execution_start', 'tool_execution_end'] for call in calls))
            self.assertEqual(comparison.execution_counts(work, 'pi', [{'name': 'codemode'}]),
                {'primaryExecutedCalls': 3, 'scriptCalls': 1, 'nestedToolCalls': 2})

    def test_failed_publication_spool_is_preserved_without_auth(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            agent = root / 'agent'
            source = agent / 'pi-tracing/.recordings/12345678-capture/process.pftrace.part'
            source.parent.mkdir(parents=True)
            source.write_bytes(b'partial trace')
            (agent / 'auth.json').write_text('not a trace')
            comparison.retain_spool(agent, root / 'run', '12345678-session')
            output = root / 'run/capture-recovery'
            self.assertEqual([p.read_bytes() for p in output.rglob('*') if p.is_file()], [b'partial trace'])
            self.assertTrue(source.exists())

    def test_classify_case_covers_empty_single_disjoint_and_overlapping(self):
        self.assertEqual(comparison.CLASSIFICATIONS, {
            'case-1': 'empty', 'case-2': 'empty', 'case-3': 'single', 'case-4': 'single',
            'case-5': 'disjoint', 'case-6': 'disjoint', 'case-7': 'overlapping', 'case-8': 'overlapping'})
        self.assertEqual(comparison.classify_case([[0, 5], [5, 10]]), 'disjoint')
        self.assertEqual(comparison.classify_case([[0, 5], [5, 5], [5, 10]]), 'disjoint')

    def test_coding_validation_requires_classification_and_luna_for_codemode(self):
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            _, expected, config, review, original = comparison.prepare(work, 'coding', 1)
            (work / 'task' / 'intervals.mjs').write_text('''export function summarizeIntervals(intervals) {
  const nonempty = intervals.filter(([s, e]) => e > s);
  let activeMs = 0, peakConcurrency = 0;
  const points = [...new Set(nonempty.flat())].sort((a, b) => a - b);
  for (let i = 0; i + 1 < points.length; i++) {
    const [a, b] = [points[i], points[i + 1]];
    const n = nonempty.filter(([s, e]) => s <= (a + b) / 2 && (a + b) / 2 < e).length;
    if (n) { activeMs += b - a; peakConcurrency = Math.max(peakConcurrency, n); }
  }
  return {activeMs, peakConcurrency};
}
''')
            (work / 'task' / 'additional.test.mjs').write_text('''import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeIntervals} from './intervals.mjs';
test('simultaneous', () => assert.deepEqual(summarizeIntervals([[0, 2], [0, 2]]), {activeMs: 2, peakConcurrency: 2}));
test('duplicated', () => assert.deepEqual(summarizeIntervals([[0, 1], [0, 1]]), {activeMs: 1, peakConcurrency: 2}));
test('zero-length', () => assert.deepEqual(summarizeIntervals([[1, 1]]), {activeMs: 0, peakConcurrency: 0}));
test('frozen', () => assert.deepEqual(summarizeIntervals(Object.freeze([Object.freeze([0, 1])])), {activeMs: 1, peakConcurrency: 1}));
''')
            (work / 'task' / 'classification.json').write_text(json.dumps(comparison.CLASSIFICATIONS))
            script = 'const luna = await models.getModelOfType("classifier", "openai", "gpt-6-luna"); const result = await models.classify(luna, {state: {}, questions: {}}); const out = {}; for (const id of Object.keys(result.answers)) out[id] = result.answers[id].choice;'
            event = {'type': 'message_end', 'message': {'role': 'assistant', 'content': [
                {'type': 'toolCall', 'name': 'codemode', 'arguments': {'code': script}},
                {'type': 'text', 'text': 'Done.'}]}}
            started = [
                {'type': 'tool_execution_start', 'toolName': 'codemode', 'toolCallId': 'script'},
                {'type': 'tool_execution_start', 'toolName': 'read', 'toolCallId': 'read', 'parentToolCallId': 'script'},
            ]
            (work / 'events.jsonl').write_text(''.join(json.dumps(e) + '\n' for e in [*started, event]))
            result = comparison.validate(work, 'pi', 'coding', expected, config, review, original, 'pi-codemode')
            self.assertTrue(result['correct'])
            # Node 16 counts test files, not tests, in the `# tests` line, so
            # the 12-test count check can fire here without a real defect.
            # Only the classification and Luna checks are asserted exactly.
            self.assertNotIn('classification.json does not match the expected interval classifications', result['protocolIssues'])
            self.assertNotIn('Pi codemode session did not classify with gpt-6-luna through result.answers', result['protocolIssues'])
            (work / 'task' / 'classification.json').write_text(json.dumps({**comparison.CLASSIFICATIONS, 'case-1': 'single'}))
            result = comparison.validate(work, 'pi', 'coding', expected, config, review, original, 'pi-codemode')
            self.assertFalse(result['correct'])
            self.assertIn('classification.json does not match the expected interval classifications', result['protocolIssues'])
            (work / 'events.jsonl').write_text(json.dumps({'type': 'message_end', 'message': {'role': 'assistant', 'content': [{'type': 'text', 'text': 'Done.'}]}}) + '\n')
            (work / 'task' / 'classification.json').write_text(json.dumps(comparison.CLASSIFICATIONS))
            result = comparison.validate(work, 'pi', 'coding', expected, config, review, original, 'pi-codemode')
            self.assertIn('Pi codemode session did not classify with gpt-6-luna through result.answers', result['protocolIssues'])
            result = comparison.validate(work, 'pi', 'coding', expected, config, review, original)
            self.assertNotIn('Pi codemode session did not classify with gpt-6-luna through result.answers', result['protocolIssues'])

    def test_correct_answer_without_tool_work_is_not_conformant(self):
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            _, expected, config, review, original = comparison.prepare(work, 'serial', 1)
            event = {'type': 'message_end', 'message': {'role': 'assistant', 'content': [
                {'type': 'text', 'text': json.dumps(expected)}]}}
            (work / 'events.jsonl').write_text(json.dumps(event) + '\n')
            result = comparison.validate(work, 'pi', 'serial', expected, config, review, original)
            self.assertTrue(result['correct'])
            self.assertTrue(result['protocolIssues'])

    def test_serial_probe_returns_six_measured_dependent_steps(self):
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            _, expected, config, _, _ = comparison.prepare(work, 'serial', 1)
            import os
            key = 'START'
            for _ in range(6):
                result = subprocess.check_output(['node', 'probe.mjs', 'step', key], cwd=work / 'task',
                    env=os.environ | {'AGENTPROF_PROBE_AUDIT': str(work / 'probe-audit.jsonl')}, text=True)
                value = json.loads(result)
                key = value.get('next', value.get('done'))
            self.assertEqual(value, expected)
            audit = comparison.events(work / 'probe-audit.jsonl')
            self.assertEqual([e['key'] for e in audit if e['phase'] == 'end'], config['chain'][:-1])
            self.assertEqual(len(audit), 12)

    def test_parallel_transcript_fragments_are_one_response(self):
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            event = lambda block: {'type': 'assistant', 'message': {'id': 'same-response', 'content': [block]}}
            lines = [event({'type': 'text', 'text': 'running'}), *[event({'type': 'tool_use',
                'name': 'Bash', 'input': {'command': f'job {i}'}}) for i in range(4)]]
            (work / 'events.jsonl').write_text(''.join(json.dumps(e) + '\n' for e in lines))
            result = comparison.messages(work, 'claude-code')
            self.assertEqual(len(result), 1)
            self.assertEqual(len(comparison.tool_calls(result[0])), 4)

    def test_oracle_rejects_original_broken_implementation(self):
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            comparison.prepare(work, 'coding', 1)
            self.assertFalse(comparison.oracle(work / 'task', work / 'oracle.log'))


if __name__ == '__main__':
    unittest.main()
