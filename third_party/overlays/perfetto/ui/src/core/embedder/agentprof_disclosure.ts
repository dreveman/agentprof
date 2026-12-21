// SPDX-License-Identifier: Apache-2.0
import m from 'mithril';
import {Button, ButtonVariant} from '../../widgets/button';
import './agentprof_disclosure.scss';

// Keep Perfetto's global hotkeys from cancelling native control activation.
export function keepDisclosureKeysLocal(event: KeyboardEvent) {
  if (
    (event.key === 'Enter' || event.key === ' ') &&
    event.target instanceof Element &&
    event.target.closest('button, summary')
  ) {
    event.stopPropagation();
  }
}

// Attach only to the header row, never to a container around its details.
// A real button owns keyboard activation; secondary actions keep their clicks.
export function actionRow(
  action: 'expanded' | 'collapsed' | 'navigate' | 'select',
  run: () => void,
) {
  return {
    'data-row-action': action,
    'onkeydown': keepDisclosureKeysLocal,
    'onclick'(event: MouseEvent) {
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest(
          'button, a, input, select, textarea, summary, [role="button"], [contenteditable]',
        )
      )
        return;
      run();
    },
  };
}

export function disclosureRow(open: boolean, toggle: () => void) {
  return actionRow(open ? 'expanded' : 'collapsed', toggle);
}

export function disclosureToggle(
  open: boolean,
  name: string,
  toggle: () => void,
  options: {label?: string; controls?: string; className?: string} = {},
) {
  return m(Button, {
    'icon': open ? 'expand_more' : 'chevron_right',
    ...(options.label !== undefined ? {label: options.label} : {}),
    'className': 'ap-disclosure-toggle ' + (options.className ?? ''),
    'title': name,
    'aria-label': name,
    'aria-expanded': String(open),
    'aria-controls': options.controls,
    'compact': true,
    'shrink': options.label !== undefined,
    'variant': ButtonVariant.Minimal,
    'onclick': (event: MouseEvent) => {
      event.stopPropagation();
      toggle();
    },
  });
}

// Keep the disclosure inside the name column, including in compact tables.
export function disclosureLabel(
  open: boolean,
  name: string,
  toggle: () => void,
  content: m.Children,
) {
  return m(
    '.ap-disclosure-label',
    disclosureToggle(
      open,
      `${open ? 'Hide' : 'Show'} details for ${name}`,
      toggle,
    ),
    m('span.ap-disclosure-text', content),
  );
}

export function disclosureHeader(
  selector: string,
  title: string,
  summary: string,
  open: boolean,
  toggle: () => void,
) {
  return m(
    selector + '.ap-disclosure-header',
    disclosureRow(open, toggle),
    m(
      'h3.pf-pytorch-subheading',
      disclosureToggle(open, title, toggle, {label: title}),
    ),
    m('span.ap-disclosure-count', summary),
  );
}
