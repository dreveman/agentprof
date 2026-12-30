// SPDX-License-Identifier: Apache-2.0
import m from 'mithril';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {SelectMenu} from './select_menu';

let root: HTMLDivElement;

beforeEach(() => {
  root = document.createElement('div');
  document.body.appendChild(root);
});

afterEach(() => {
  m.render(root, []);
  root.remove();
});

test('SelectMenu renders trigger with expand_more, opens popup menu, and switches selection', () => {
  let current = 'size';
  const onChange = vi.fn((next: string) => {
    current = next;
  });
  const options = [
    {value: 'size', content: 'Largest change', description: 'Largest change'},
    {value: 'time', content: 'Time', description: 'Time'},
  ];
  const draw = () => {
    m.render(
      root,
      m(SelectMenu, {
        ariaLabel: 'Context order',
        menuLabel: 'Context order',
        value: current,
        options,
        onChange,
      }),
    );
  };
  draw();

  const trigger = root.querySelector<HTMLButtonElement>(
    'button.ap-select-trigger[aria-label="Context order"]',
  );
  expect(trigger).not.toBeNull();
  expect(trigger?.getAttribute('aria-expanded')).toBe('false');
  expect(trigger?.getAttribute('aria-haspopup')).toBe('menu');
  expect(trigger?.textContent).toContain('Largest change');
  expect(trigger?.textContent).toContain('expand_more');

  trigger?.click();
  draw();
  expect(trigger?.getAttribute('aria-expanded')).toBe('true');

  const items = [...document.body.querySelectorAll<HTMLButtonElement>('.ap-select-menu [role="menuitemradio"]')];
  expect(items).toHaveLength(2);
  expect(items[0]?.getAttribute('aria-checked')).toBe('true');
  expect(items[1]?.getAttribute('aria-checked')).toBe('false');

  items[1]?.click();
  draw();
  expect(onChange).toHaveBeenCalledWith('time');
  expect(trigger?.textContent).toContain('Time');
});

test('SelectMenu switches cleanly between rich vnode options and empty-value string options', () => {
  let current = 'results';
  const options = [
    {value: '', content: 'All categories', description: 'All categories'},
    {
      value: 'results',
      content: () => m('span.ap-select-option', m('i.ap-select-swatch'), m('span', 'Tool results')),
      description: 'Tool results',
    },
    {
      value: 'tools',
      content: () => m('span.ap-select-option', m('i.ap-select-swatch'), m('span', 'Tool definitions')),
      description: 'Tool definitions',
    },
  ];
  const draw = () => {
    m.render(
      root,
      m(SelectMenu, {
        ariaLabel: 'Context category',
        value: current,
        options,
        onChange: (next) => {
          current = next;
        },
      }),
    );
  };
  draw();

  const trigger = root.querySelector<HTMLButtonElement>('button[aria-label="Context category"]')!;
  expect(trigger.textContent).toContain('Tool results');

  // Open while rich vnode is active, switch to another rich vnode.
  trigger.click();
  draw();
  document.body.querySelector<HTMLButtonElement>('[role="menuitemradio"][aria-label="Tool definitions"]')!.click();
  draw();
  expect(current).toBe('tools');
  expect(trigger.textContent).toContain('Tool definitions');
  expect(trigger.textContent).not.toContain('Tool results');

  // Open again and switch back to the empty-string string option.
  trigger.click();
  draw();
  document.body.querySelector<HTMLButtonElement>('[role="menuitemradio"][aria-label="All categories"]')!.click();
  draw();
  expect(current).toBe('');
  expect(trigger.textContent).toContain('All categories');
  expect(trigger.textContent).not.toContain('Tool definitions');
});
