// SPDX-License-Identifier: Apache-2.0
// Copyright (C) 2026 The Android Open Source Project
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//      http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import m from 'mithril';
import {Icon} from '../../widgets/icon';
import type {AcceleratorDevice} from './overview_data';

export interface AcceleratorVendorInfo {
  readonly key: 'nvidia' | 'amd' | 'intel' | 'apple' | 'generic';
  readonly label: string;
}

export function detectAcceleratorVendor(
  vendorOrName: string | null | undefined,
  apis: ReadonlyArray<string> = [],
): AcceleratorVendorInfo {
  const devText = (vendorOrName ?? '').toLowerCase();
  const apiText = apis.join(' ').toLowerCase();
  if (devText.includes('nvidia')) {
    return {key: 'nvidia', label: 'NVIDIA'};
  }
  if (
    devText.includes('amd') ||
    devText.includes('advanced micro devices') ||
    devText.includes('rocm') ||
    devText.includes('instinct') ||
    devText.includes('radeon')
  ) {
    return {key: 'amd', label: 'AMD'};
  }
  if (devText.includes('intel')) {
    return {key: 'intel', label: 'Intel'};
  }
  if (devText.includes('apple')) {
    return {key: 'apple', label: 'Apple'};
  }
  if (apiText.includes('cuda')) {
    return {key: 'nvidia', label: 'NVIDIA'};
  }
  if (apiText.includes('rocm') || apiText.includes('hip')) {
    return {key: 'amd', label: 'AMD'};
  }
  if (apiText.includes('xpu')) {
    return {key: 'intel', label: 'Intel'};
  }
  if (apiText.includes('mps')) {
    return {key: 'apple', label: 'Apple'};
  }
  return {key: 'generic', label: vendorOrName ?? 'Accelerator'};
}

const NVIDIA_EYE_PATH =
  'M114.4 0.4L269.6 0.4L269.6 164.6L115.1 164.9L114.0 163.0L114.0 148.0L115.1 146.1L133.0 146.0L149.9 143.9L165.9 140.9L191.9 133.9L209.7 127.7L233.7 116.7L247.7 107.7L250.6 104.3L243.7 99.3L223.0 88.1L190.7 112.7L167.7 124.7L142.9 131.9L135.0 133.0L115.1 132.9L114.4 132.6L114.1 131.9L113.6 119.4L96.3 112.7L84.8 104.3L73.3 89.7L66.1 73.9L66.1 73.1L66.3 72.3L69.8 68.8L83.3 59.3L96.3 53.3L113.3 49.3L113.6 35.4L108.0 35.0L102.1 36.1L85.3 41.3L67.3 51.3L56.8 59.8L50.7 66.7L47.3 70.3L47.1 71.1L47.1 71.9L55.3 89.7L60.3 97.7L67.8 107.3L75.8 115.3L87.3 123.7L100.3 129.7L113.3 132.8L113.9 143.9L113.6 144.6L112.9 144.9L109.0 145.0L86.3 138.7L72.3 131.7L56.8 120.3L41.8 104.3L32.3 90.7L24.3 75.7L22.1 69.9L22.8 67.8L41.3 52.3L58.3 41.3L86.3 28.3L107.1 23.1L113.6 23.4L114.1 32.9L114.4 33.6L115.1 33.9L132.9 35.1L141.7 37.3L155.7 43.3L172.3 54.8L184.3 66.8L185.6 69.8L175.3 82.3L163.3 93.3L152.7 100.7L140.7 106.7L131.0 109.0L120.1 108.9L114.3 106.7L113.6 62.4L108.1 62.1L100.3 64.3L92.8 68.8L86.3 75.3L90.3 85.7L96.3 94.7L106.3 103.7L113.6 107.4L114.4 118.6L120.0 120.0L137.9 118.9L151.7 114.7L162.7 109.7L175.7 101.7L189.3 91.3L208.3 73.3L211.6 68.8L208.3 63.8L191.7 48.3L175.7 37.3L161.7 30.3L149.9 26.1L136.9 23.1L114.4 21.6ZM115.1 49.1L114.0 51.0L114.4 61.6L123.7 64.3L129.3 67.8L133.7 72.3L142.3 85.7L144.7 85.7L154.3 77.3L163.6 69.3L162.3 66.8L153.7 59.3L145.7 54.3L133.9 50.1L128.0 49.0Z';

const NVIDIA_WORDMARK_PATH =
  'M0.4 194.4L37.9 194.1L47.7 196.3L55.3 200.8L59.7 207.3L61.9 215.1L61.6 255.6L45.4 255.6L45.0 226.0L44.9 221.1L43.7 216.3L39.7 211.3L33.9 209.1L18.4 209.4L17.9 254.9L16.0 256.0L0.4 255.6ZM65.4 194.4L83.6 194.4L97.3 241.6L100.9 232.9L112.4 194.4L129.6 194.4L126.7 204.7L109.6 255.6L86.1 255.9L84.3 254.7L67.1 201.9ZM138.3 194.3L153.0 194.0L154.9 195.1L155.0 254.0L153.9 255.9L139.0 256.0L137.1 254.9L137.0 197.0ZM166.4 194.4L196.0 194.0L203.9 195.1L214.7 199.3L219.3 203.8L221.7 207.3L224.9 217.1L225.0 233.0L221.7 244.7L218.3 249.3L211.7 253.7L202.9 255.9L166.4 255.6ZM234.4 194.4L249.0 194.0L250.9 195.1L250.6 255.6L236.0 256.0L234.1 254.9ZM283.3 194.3L305.6 194.4L328.7 251.3L329.6 255.6L312.3 255.7L308.7 246.3L308.3 245.8L307.7 245.3L305.0 245.0L280.1 245.1L278.3 247.3L275.6 255.6L258.4 255.7L280.3 199.3ZM293.8 206.4L283.4 233.3L283.4 233.7L284.1 233.9L293.0 234.0L302.9 233.9L303.6 233.6L303.9 233.0ZM184.1 208.1L183.0 210.0L183.4 242.6L193.9 242.9L203.3 239.3L206.7 234.7L207.9 230.9L207.9 220.1L205.7 214.3L201.7 210.3L195.9 208.1ZM341.3 242.3L346.7 243.3L349.7 246.3L350.9 249.1L350.9 251.9L349.7 254.7L346.7 257.7L343.7 258.7L338.3 257.7L335.3 254.7L334.1 251.9L334.1 249.1L335.3 246.3L338.3 243.3ZM342.1 244.1L337.3 247.3L336.4 250.3L337.3 253.7L337.8 254.3L338.3 254.6L338.7 254.6L338.9 253.9L339.4 246.4L343.0 246.0L345.7 247.3L345.9 249.9L344.4 251.8L345.9 254.0L344.3 254.7L341.3 251.4L340.9 253.9L339.4 255.7L342.1 256.9L345.7 255.7L347.7 253.7L348.6 250.8L347.3 246.8ZM342.1 248.1L341.4 249.6L342.1 249.9L342.9 249.9L343.6 248.4L342.9 248.1Z';

const AMD_WORDMARK_PATH =
  'M34.3 6.3L55.0 6.0L57.7 7.3L92.7 86.3L92.6 89.6L72.3 89.7L70.3 86.7L65.3 73.8L59.0 73.0L29.1 73.1L27.3 74.3L21.6 89.6L3.0 90.0L0.4 88.8L31.3 11.3ZM104.3 6.3L120.7 6.3L148.0 36.9L168.8 12.8L175.3 6.3L191.6 6.4L191.6 89.6L172.4 89.6L172.0 62.0L171.7 38.4L169.8 39.8L150.3 63.3L148.0 64.0L144.8 62.3L126.3 39.8L124.3 38.4L123.9 88.9L122.0 90.0L106.0 90.0L103.8 89.3L103.0 87.0L103.0 9.0ZM209.3 6.3L243.0 6.0L246.1 6.9L254.9 7.1L263.7 9.3L273.7 14.3L279.3 18.8L283.7 24.3L288.9 36.1L290.0 41.0L290.0 56.0L287.7 64.7L284.7 70.7L277.8 78.8L268.7 84.7L253.9 88.9L246.1 89.1L243.0 90.0L211.0 90.0L208.8 89.3L208.0 87.0L208.0 9.0ZM230.1 22.1L229.0 24.0L229.4 73.6L248.9 73.9L253.7 72.7L261.8 67.8L266.7 60.7L269.0 53.0L268.9 42.1L267.7 37.3L263.7 30.3L257.7 25.3L248.9 22.1ZM45.7 27.4L44.3 29.3L34.1 57.9L34.4 58.6L35.1 58.9L47.0 59.0L57.0 59.0L58.6 58.3Z';

const AMD_ARROW_PATH =
  'M306.4 0.3L399.6 0.4L399.7 94.6L375.8 71.3L374.3 68.7L373.6 26.4L331.3 25.7ZM330.3 32.4L331.0 34.0L331.4 68.6L367.6 69.3L342.3 95.3L340.0 96.0L307.0 96.0L305.1 94.9L305.3 57.3Z';

export function renderAcceleratorVendorIcon(
  vendor: AcceleratorVendorInfo,
): m.Children {
  if (vendor.key === 'nvidia') {
    return m(
      'span.pf-pytorch-accelerator-chip__icon.pf-pytorch-accelerator-chip__icon--nvidia',
      {'aria-hidden': 'true', 'data-vendor': 'nvidia', 'title': 'NVIDIA'},
      m(
        'svg',
        {
          xmlns: 'http://www.w3.org/2000/svg',
          viewBox: '0 0 351 259',
        },
        m('path', {
          'fill': '#76B900',
          'fill-rule': 'evenodd',
          'd': NVIDIA_EYE_PATH,
        }),
        m('path', {
          'fill': 'currentColor',
          'fill-rule': 'evenodd',
          'd': NVIDIA_WORDMARK_PATH,
        }),
      ),
    );
  }
  if (vendor.key === 'amd') {
    return m(
      'span.pf-pytorch-accelerator-chip__icon.pf-pytorch-accelerator-chip__icon--amd',
      {'aria-hidden': 'true', 'data-vendor': 'amd', 'title': 'AMD'},
      m(
        'svg',
        {
          xmlns: 'http://www.w3.org/2000/svg',
          viewBox: '0 0 400 96',
        },
        m('path', {
          'fill': 'currentColor',
          'fill-rule': 'evenodd',
          'd': AMD_WORDMARK_PATH,
        }),
        m('path', {
          'fill': '#4BA579',
          'fill-rule': 'evenodd',
          'd': AMD_ARROW_PATH,
        }),
      ),
    );
  }
  return m(
    `span.pf-pytorch-accelerator-chip__icon.pf-pytorch-accelerator-chip__icon--${vendor.key}`,
    {'aria-hidden': 'true', 'data-vendor': vendor.key},
    m(Icon, {icon: 'developer_board'}),
  );
}

// Both views identify a device with the same API and recorded hardware name.
export function acceleratorPresentation(
  device: AcceleratorDevice | undefined,
  apis: ReadonlyArray<string>,
  showIndex = false,
): {label: string; vendor: AcceleratorVendorInfo} {
  const baseName = (device?.name ?? device?.vendor ?? 'Accelerator')
    .trim()
    .replace(/\s+#\d+$/, '');
  const deviceLabel =
    showIndex && device ? `${baseName} #${device.index}` : baseName;
  return {
    label: [...apis, deviceLabel].join(' · '),
    vendor: detectAcceleratorVendor(
      `${device?.vendor ?? ''} ${device?.name ?? ''}`.trim() || undefined,
      apis,
    ),
  };
}

/** Names and vendor icons of the hardware a profile ran on. */
export function spanAcceleratorPresentation(
  span: {readonly acceleratorLabels?: ReadonlyArray<string>},
) {
  const vendors = new Map<string, AcceleratorVendorInfo>();
  const hardware = span.acceleratorLabels?.map((name) => {
    const api = name.startsWith('GPU_API_') ? name : undefined;
    const vendor = api
      ? detectAcceleratorVendor(undefined, [api])
      : detectAcceleratorVendor(name);
    vendors.set(vendor.key, vendor);
    if (!api) return name;
    const apiLabel = api.slice('GPU_API_'.length).replaceAll('_', ' ');
    return vendor.key === 'generic'
      ? apiLabel
      : `${vendor.label} (${apiLabel})`;
  });
  const hardwareText = hardware?.join(', ');
  return {
    hardwareText,
    icons: hardwareText
      ? m(
          'span.pf-pytorch-span-accelerator-icons',
          {'role': 'img', 'aria-label': hardwareText, 'title': hardwareText},
          [...vendors.values()].map(renderAcceleratorVendorIcon),
        )
      : undefined,
  };
}
