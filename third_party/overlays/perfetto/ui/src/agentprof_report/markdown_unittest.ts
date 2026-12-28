// SPDX-License-Identifier: Apache-2.0
import {expect, test} from 'vitest';
import {agentReport, blockMark, htmlToMarkdown} from './markdown';

test('the HTML of reports becomes Markdown', () => {
  expect(htmlToMarkdown(`<!-- not <b>shown</b> -->
<h1>Why  <i>so</i> slow?</h1>
<p class="report-meta">Pi &middot; 1 turn &#8212; a &lt; b</p>
<p class='report-answer'>It <strong>waits</strong>.</p>
<style>p > b {color: red}</style><script>alert("<p>")</script>
<div><p>See <a href="https://example.com/?a=1&amp;b=2">the <code>docs</code></a>,
<a href="#top">above</a><br>and more.</div>
<blockquote><p>One</p><p>Two</p></blockquote>`)).toBe(`# Why *so* slow?

Pi · 1 turn — a < b

**Answer:** It **waits**.

See [the \`docs\`](https://example.com/?a=1&b=2), above
and more.

> One
>
> Two`);
});

test('lists, tables and code keep their form', () => {
  expect(htmlToMarkdown(`<ul>
  <li>One
    <ol><li>First<li>Second</ol>
  </li>
  <li><p>Two</p></li>
</ul>
<table><caption>Runs</caption><thead><tr><th>Run<th>Time</tr></thead><tbody><tr><td>a | b</td><td>2 <b>s</b></td></tr></tbody></table>
<pre><code>
if (a &lt; b) {
  go();
}
</code></pre>`)).toBe(`- One
  1. First
  2. Second
- Two

Runs

| Run | Time |
|---|---|
| a \\| b | 2 **s** |

\`\`\`
if (a < b) {
  go();
}
\`\`\``);
});

test('evidence names its queries, and repeated tables are written once', () => {
  const rows = {title: 'dev_table', queries: ['SELECT 1', 'SELECT 2;'], rows: [{id: 7}]};
  const report = agentReport(`<h1>T</h1><p>Took ${blockMark(0)}, twice ${blockMark(1)}.</p>${blockMark(2)}\n${blockMark(3)}`, [
    {title: '', text: '2 s', query: 'SELECT `a`'},
    {title: '', text: '## 4\n<b>s', query: 'SELECT `a`'},
    {title: 'First', text: [rows]},
    {title: 'Second', note: 'Again.', text: [rows]},
  ], {trace: 'a\nb.tar', sha256: 'abc', created: '2026-01-02'}, true);
  expect(report).toContain('trace: "a\\nb.tar"\nsha256: abc\n');
  expect(report).toContain('recorded_text: included, in quotes');
  expect(report).toContain('# T\n\nTook 2 s [q1], twice ## 4 \\<b>s [q1].\n\n**First**\n\ndev_table [q2, q3] (1 row)\n\nid: 7\n\n' +
    '**Second**\n\ndev_table [q2, q3]: shown above\n\n## Queries');
  expect(report).toContain('```sql\n-- q1\nSELECT `a`;\n\n-- q2\nSELECT 1;\n\n-- q3\nSELECT 2;\n```');
});
