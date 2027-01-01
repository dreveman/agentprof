// SPDX-License-Identifier: Apache-2.0
import {expect, test} from 'vitest';
import {buildReport, findElements, type ReportData, ReportError} from './document';
import {ReportSource} from './elements';
import {packTimes} from './links';
import {SavedEngine} from './engine';
import {decode, type SavedTable} from './codec';

const problems = (page: string): readonly string[] => {
  try {
    findElements(page);
  } catch (error) {
    return (error as ReportError).problems;
  }
  return [];
};

test('elements are found with their attributes, text and line', () => {
  const page = `<h1>Title</h1>
<!-- <ap-nothing> is only mentioned here -->
<ap-table title="Fast &amp; &quot;slow&quot;" note='It&#39;s "fine"'
  columns="a:A">
  SELECT a FROM t WHERE a < 2 && b > '<b>'
</ap-table>
<ap-turns turn="2" open></ap-turns>`;
  const [table, turns] = findElements(page);
  expect(table).toMatchObject({line: 3, name: 'table', request: {
    params: {title: 'Fast & "slow"', note: 'It\'s "fine"', columns: 'a:A'},
    body: `SELECT a FROM t WHERE a < 2 && b > '<b>'`,
  }});
  expect(turns).toMatchObject({line: 7, name: 'turns', request: {params: {turn: '2', open: ''}, body: ''}});
  expect(page.slice(turns!.start, turns!.end)).toBe('<ap-turns turn="2" open></ap-turns>');
});

test('all mistakes of a page are reported with their lines', () => {
  expect(problems('<ap-chart></ap-chart>\n<ap-turns limt="1"></ap-turns>\n</ap-context>\n<ap-models>text</ap-models>\n<ap-tools/>\n<ap-tools a=b></ap-tools>')).toEqual([
    expect.stringMatching(/^Line 1: Unknown element <ap-chart>\. Known elements: value, table, /),
    expect.stringMatching(/^Line 2: <ap-turns> has no attribute "limt"\. It has profile, baseline, turn, /),
    'Line 3: </ap-context> has no opening tag.',
    'Line 4: <ap-models> must be empty.',
    'Line 5: <ap-tools> needs a closing tag: </ap-tools>.',
    expect.stringMatching(/^Line 6: .*attribute "a"/),
    expect.stringMatching(/^Line 6: .*Quote all attribute values/),
  ]);
});

const table = (row: SavedTable['rows'][number]): SavedTable => ({columns: Object.keys(row), rows: [row]});
const ASSETS = {script: 'run("</script>")', style: 'p{}'};
const PROVENANCE = {trace: '<run>.pftrace', sha256: 'abc', created: '2026-01-02'};
const source = (tables: Record<string, SavedTable>, includeContent = false) =>
  new ReportSource(new SavedEngine(new Map(Object.entries(tables))), includeContent);

test('recorded text and file names cannot become markup or end the script', async () => {
  const attack = '</script><img src=x onerror=alert(1)>';
  const {html, markdown, log} = await buildReport(source({'SELECT x': table({x: attack}), 'SELECT n': table({n: 2.345})}),
    '<h1>A <i>b</i> &amp; c</h1><p>Took <ap-value digits="1" unit=" s">SELECT n</ap-value>.</p><ap-table title="T">SELECT x</ap-table>',
    ASSETS, PROVENANCE);
  const page = new DOMParser().parseFromString(html, 'text/html');
  expect(page.title).toBe('A b & c');
  expect(page.querySelector('img')).toBeNull();
  expect(page.querySelectorAll('script')).toHaveLength(3);
  expect(page.querySelector('.report-source')?.textContent).toContain('<run>.pftrace');
  expect(page.querySelector('meta[http-equiv]')?.getAttribute('content')).toContain(`default-src 'none'`);
  expect(page.querySelectorAll('[data-ap]')).toHaveLength(2);
  expect(log).toEqual(['Line 1: <ap-value> = 2.3 s', expect.stringContaining('x: \\</script>\\<img')]);
  // Numbers show without scripts, and agents find their report before the styles.
  expect(page.querySelector('p span[data-ap]')?.textContent).toBe('2.3 s');
  expect(html.indexOf('report: agentprof-evidence/1')).toBeLessThan(html.indexOf('<style>'));
  expect(page.getElementById('agent-report')?.textContent?.replaceAll('<\\/', '</').trim()).toBe(markdown.trim());
  expect(markdown).toContain('Took 2.3 s [q1].');
});

test('no report is made when an element fails', async () => {
  const failing = buildReport(source({'SELECT 1': table({a: 1n, b: 2n}), 'SELECT 2': table({a: null})}),
    '<h1>x</h1>\n<ap-value>SELECT 1</ap-value>\n<ap-value>SELECT 2</ap-value>\n<ap-value></ap-value>\n<ap-value format="seconds">SELECT 1</ap-value>',
    ASSETS, PROVENANCE);
  await expect(failing).rejects.toMatchObject({problems: [
    expect.stringMatching(/^Line 2: .*one row with one column, not 1 rows with 2/),
    expect.stringMatching(/^Line 3: .*not recorded/),
    expect.stringMatching(/^Line 4: .*Write a PerfettoSQL query/),
    expect.stringMatching(/^Line 5: .*Unknown format "seconds"/),
  ]});
  await expect(buildReport(source({}), '<p>No heading</p>', ASSETS, PROVENANCE)).rejects.toThrow('needs a heading');
  await expect(buildReport(source({}), '<body><h1>x</h1></body>', ASSETS, PROVENANCE)).rejects.toThrow('only the content');
});

test('links carry the saved state and the times of events', async () => {
  const events = 'INCLUDE PERFETTO MODULE dev.agentprof.recording;';
  const engine = {
    async query(sql: string) {
      expect(sql).toContain(events);
      expect(sql).toContain('(7)');
      return new SavedEngine(new Map([[sql, {columns: ['id', 'ts'], rows: [{id: 7n, ts: 9007199254740993n}]}]])).query(sql);
    },
  };
  const linked = new ReportSource(engine, false, async (stateFile) => ({state: `state of ${stateFile}`}));
  linked.saving.tables.set('SELECT 1', {columns: ['id'], rows: [{id: 7}]});
  const {html, markdown} = await buildReport(
    linked,
    '<h1>Links</h1><p>See <ap-link state="slow.json" label="the slowest kernel"></ap-link>.</p>',
    ASSETS, PROVENANCE, async () => ({ui: 'https://ui.example', recording: {id: 'uuid-1', file: 'run.pftrace'}}),
  );
  const {items, links} = decode(/id="report-data">(.*?)<\/script>/s.exec(html)![1]!) as ReportData;
  expect(items.e1!.data).toEqual({label: 'the slowest kernel', state: 'state of slow.json'});
  expect(links).toEqual({ui: 'https://ui.example', recording: {id: 'uuid-1', file: 'run.pftrace'},
    events: packTimes(new Map([[7, 9007199254740993n]]))});
  expect(markdown).toContain('See the slowest kernel.');
});

test('a recording in Google Drive has a link for people without the report', async () => {
  const state = async () => ({state: 'the state', event: 7});
  const page = '<h1>Links</h1><p>See <ap-link state="slow.json" label="the slowest kernel"></ap-link>.</p>';
  const recording = {id: 'uuid-1', file: 'run.pftrace', drive: '?state=%7B%7D&drive_client=a'};
  const {html, markdown} = await buildReport(new ReportSource(new SavedEngine(new Map()), false, state), page, ASSETS, PROVENANCE,
    async () => ({ui: 'https://ui.example/', recording}));
  const {links} = decode(/id="report-data">(.*?)<\/script>/s.exec(html)![1]!) as ReportData;
  expect(links?.recording).toEqual(recording);
  expect(html).toContain('href="https://ui.example/?state=%7B%7D&amp;drive_client=a"');
  expect(markdown).toContain('\nui_link: https://ui.example/?state=%7B%7D&drive_client=a\n');
  expect(markdown).toContain('See the slowest kernel (event 7).');
});

test('a page with problems uploads nothing', async () => {
  let asked = 0;
  await expect(buildReport(source({}), '<h1>x</h1><ap-value></ap-value>', ASSETS, PROVENANCE, async () => {
    asked++;
    return {ui: 'https://ui.example/', recording: {id: 'uuid-1', file: 'run.pftrace'}};
  })).rejects.toThrow('Write a PerfettoSQL query');
  expect(asked).toBe(0);
});
