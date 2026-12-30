// SPDX-License-Identifier: Apache-2.0
// Consistent popup dropdown selector matching the top-level Profile picker.
import m from 'mithril';
import {Menu, MenuItem} from '../../widgets/menu';
import {Popup, PopupPosition} from '../../widgets/popup';

export interface SelectMenuOption<T extends string = string> {
  readonly value: T;
  /** Visible content rendered in both the trigger and the menu item.
   * Use a factory function for Mithril vnodes so trigger and menu items
   * never share the same vnode instance. */
  readonly content: string | (() => m.Children);
  /** Plain text description used for title and accessible option labels. */
  readonly description: string;
}

function renderContent(content: string | (() => m.Children)): m.Children {
  return typeof content === 'function' ? content() : content;
}

export interface SelectMenuAttrs<T extends string = string> {
  readonly id?: string;
  readonly ariaLabel: string;
  /** Optional custom aria-label on the trigger button (defaults to ariaLabel). */
  readonly triggerAriaLabel?: string;
  readonly menuLabel?: string;
  readonly value: T;
  readonly options: ReadonlyArray<SelectMenuOption<T>>;
  readonly onChange: (value: T) => void;
  readonly triggerClassName?: string;
  readonly menuClassName?: string;
  readonly itemClassName?: string;
}

export class SelectMenu implements m.ClassComponent<SelectMenuAttrs<string>> {
  private open = false;
  private trigger?: HTMLButtonElement;

  view({attrs}: m.CVnode<SelectMenuAttrs<string>>): m.Children {
    const {
      id,
      ariaLabel,
      triggerAriaLabel,
      menuLabel,
      value,
      options,
      onChange,
      triggerClassName,
      menuClassName,
      itemClassName,
    } = attrs;
    const current = options.find((opt) => opt.value === value) ?? options[0];
    if (current === undefined) return undefined;

    return m(
      Popup,
      {
        className: menuClassName
          ? `pf-popup-menu ap-select-menu ${menuClassName}`
          : 'pf-popup-menu ap-select-menu',
        position: PopupPosition.BottomStart,
        showArrow: false,
        fitContent: true,
        onChange: (open) => {
          this.open = open;
          if (!open) this.trigger?.focus();
        },
        trigger: m(MenuItem, {
          'id': id,
          'className': triggerClassName
            ? `ap-select-trigger ${triggerClassName}`
            : 'ap-select-trigger',
          'label': renderContent(current.content),
          'title': current.description,
          'aria-label': triggerAriaLabel ?? ariaLabel,
          'aria-expanded': String(this.open),
          'aria-haspopup': 'menu',
          'rightIcon': 'expand_more',
          'closePopupOnClick': false,
          'oncreate': ({dom}) => {
            this.trigger = dom as HTMLButtonElement;
          },
          'onremove': () => {
            this.open = false;
            this.trigger = undefined;
          },
          'onkeydown': (e: KeyboardEvent) => {
            if (!this.open && e.key === 'ArrowDown') {
              e.preventDefault();
              this.trigger?.click();
            }
          },
        }),
      },
      this.open &&
        m(
          Menu,
          {
            'role': 'menu',
            'aria-label': menuLabel ?? ariaLabel,
            'onkeydown': (e: KeyboardEvent) => {
              if (e.key === 'Tab') {
                this.trigger?.click();
                return;
              }
              const item = e.target as HTMLButtonElement;
              const menu = e.currentTarget as HTMLElement;
              let next: Element | null;
              switch (e.key) {
                case 'Home':
                  next = menu.firstElementChild;
                  break;
                case 'End':
                  next = menu.lastElementChild;
                  break;
                case 'ArrowDown':
                  next = item.nextElementSibling ?? menu.firstElementChild;
                  break;
                case 'ArrowUp':
                  next = item.previousElementSibling ?? menu.lastElementChild;
                  break;
                default:
                  return;
              }
              if (next instanceof HTMLButtonElement) {
                e.preventDefault();
                next.focus();
              }
            },
          },
          options.map((option) => {
            const isCurrent = option.value === current.value;
            return m(MenuItem, {
              'key': `opt:${option.value}`,
              'label': renderContent(option.content),
              'title': option.description,
              'aria-label': option.description,
              'role': 'menuitemradio',
              'aria-checked': String(isCurrent),
              'tabindex': -1,
              'active': isCurrent,
              'rightIcon': isCurrent ? 'check' : undefined,
              'className': itemClassName
                ? `ap-select-item ${itemClassName}`
                : 'ap-select-item',
              'oncreate': ({dom}) => {
                if (isCurrent) (dom as HTMLButtonElement).focus();
              },
              'onclick': () => {
                if (!isCurrent) onChange(option.value);
              },
            });
          }),
        ),
    );
  }
}
