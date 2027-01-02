// SPDX-License-Identifier: Apache-2.0
// HTML templates for agentprof.dev (landing page, docs shell, examples gallery).

import { escapeHtml } from './markdown.mjs';
import { BUNDLED_EXAMPLES, CASE_STUDIES, DOC_SECTIONS, REPO_URL, SITE_URL, UI_URL } from './pages.mjs';

// Official harness & accelerator SVGs matching Agent Profiler UI.
export const HARNESS_SVGS = {
  pi: `<svg viewBox="0 0 800 800" aria-hidden="true"><path fill="#F09082" d="M165.29 165.29H517.36V400H400V282.65H165.29Z"/><path fill="#4E9ABF" d="M165.29 282.65H282.65V400H400V517.36H282.65V634.72H165.29Z"/><path fill="#F1BE58" d="M517.36 400H634.72V634.72H517.36Z"/></svg>`,
  claude: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#D97757" d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z"/></svg>`,
  codex: `<svg viewBox="0 0 512 509.639" aria-hidden="true"><path fill="currentColor" d="M412.037 221.764a90.834 90.834 0 004.648-28.67 90.79 90.79 0 00-12.443-45.87c-16.37-28.496-46.738-46.089-79.605-46.089-6.466 0-12.943.683-19.264 2.04a90.765 90.765 0 00-67.881-30.515h-.576c-.059.002-.149.002-.216.002-39.807 0-75.108 25.686-87.346 63.554-25.626 5.239-47.748 21.31-60.682 44.03a91.873 91.873 0 00-12.407 46.077 91.833 91.833 0 0023.694 61.553 90.802 90.802 0 00-4.649 28.67 90.804 90.804 0 0012.442 45.87c16.369 28.504 46.74 46.087 79.61 46.087a91.81 91.81 0 0019.253-2.04 90.783 90.783 0 0067.887 30.516h.576l.234-.001c39.829 0 75.119-25.686 87.357-63.588 25.626-5.242 47.748-21.312 60.682-44.033a91.718 91.718 0 0012.383-46.035 91.83 91.83 0 00-23.693-61.553l-.004-.005zM275.102 413.161h-.094a68.146 68.146 0 01-43.611-15.8 56.936 56.936 0 002.155-1.221l72.54-41.901a11.799 11.799 0 005.962-10.251V241.651l30.661 17.704c.326.163.55.479.596.84v84.693c-.042 37.653-30.554 68.198-68.21 68.273h.001zm-146.689-62.649a68.128 68.128 0 01-9.152-34.085c0-3.904.341-7.817 1.005-11.663.539.323 1.48.897 2.155 1.285l72.54 41.901a11.832 11.832 0 0011.918-.002l88.563-51.137v35.408a1.1 1.1 0 01-.438.94l-73.33 42.339a68.43 68.43 0 01-34.11 9.12 68.359 68.359 0 01-59.15-34.11l-.001.004zm-19.083-158.36a68.044 68.044 0 0135.538-29.934c0 .625-.036 1.731-.036 2.5v83.801l-.001.07a11.79 11.79 0 005.954 10.242l88.564 51.13-30.661 17.704a1.096 1.096 0 01-1.034.093l-73.337-42.375a68.36 68.36 0 01-34.095-59.143 68.412 68.412 0 019.112-34.085l-.004-.003zm251.907 58.621l-88.563-51.137 30.661-17.697a1.097 1.097 0 011.034-.094l73.337 42.339c21.109 12.195 34.132 34.746 34.132 59.132 0 28.604-17.849 54.199-44.686 64.078v-86.308c.004-.032.004-.065.004-.096 0-4.219-2.261-8.119-5.919-10.217zm30.518-45.93c-.539-.331-1.48-.898-2.155-1.286l-72.54-41.901a11.842 11.842 0 00-5.958-1.611c-2.092 0-4.15.558-5.957 1.611l-88.564 51.137v-35.408l-.001-.061a1.1 1.1 0 01.44-.88l73.33-42.303a68.301 68.301 0 0134.108-9.129c37.704 0 68.281 30.577 68.281 68.281a68.69 68.69 0 01-.984 11.545v.005zm-191.843 63.109l-30.668-17.704a1.09 1.09 0 01-.596-.84v-84.692c.016-37.685 30.593-68.236 68.281-68.236a68.332 68.332 0 0143.689 15.804 63.09 63.09 0 00-2.155 1.222l-72.54 41.9a11.794 11.794 0 00-5.961 10.248v.068l-.05 102.23zm16.655-35.91l39.445-22.782 39.444 22.767v45.55l-39.444 22.767-39.445-22.767v-45.535z"/></svg>`,
  muse: `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path fill="#0082FB" d="M5.21566 12.2946C5.21566 11.8137 5.03842 11.4863 4.6187 10.821C4.16268 10.0982 2.76322 8.00886 2.30627 7.32052C1.84933 6.63248 1.53546 6.29985 0.977897 6.29985C0.35448 6.30016 0 6.75834 0 7.24052C0 7.7227 0.286784 8.10179 0.607724 8.58028C1.08146 9.28661 2.68633 11.6646 3.18239 12.3899C2.70886 13.0637 1.2199 15.3465 0.587415 16.2838C0.265245 16.7616 0.000307708 17.0776 0.000307708 17.5435C0.000307708 18.0094 0.346172 18.4753 0.969589 18.4753C1.52716 18.4753 1.84963 18.1512 2.30658 17.4632C2.76353 16.7752 4.04729 14.7391 4.5067 14.0326C4.97072 13.2307 5.21566 12.755 5.21566 12.2946Z"/><path fill="currentColor" d="M20.4257 9.80188C20.4586 8.7849 19.8844 8.40765 19.2939 8.40765C18.6213 8.40765 18.1458 8.86706 17.6864 9.58864C17.1462 10.4107 15.8154 12.7717 15.1032 14.0463C15.1791 13.2078 15.2945 11.9481 15.3571 11.3438C15.5048 9.94958 15.6196 8.62089 15.6196 7.86639C15.6196 6.91496 15.2094 6.32447 14.4715 6.32447C13.8973 6.32447 13.4545 6.60325 13.0117 7.32513C12.6674 7.86639 11.5027 9.86742 10.3873 12.1146C10.2982 12.3058 9.77366 13.3178 9.54375 13.7604C9.64787 13.0767 9.87707 11.5401 10.0211 10.3367C10.2257 8.76767 10.3894 7.59038 10.3894 6.7211C10.3894 5.85183 9.87157 5.38965 9.11615 5.38965C8.51089 5.38965 8.01701 5.70628 7.44991 6.29831C6.94803 6.82265 6.37077 7.57899 5.87413 8.29011C5.38211 8.94614 5.28056 9.27231 5.28056 9.64095C5.28056 9.89942 5.3898 10.1388 5.56704 10.3096C5.71689 10.4536 5.93198 10.5687 6.18092 10.5687C6.59694 10.5687 6.90465 10.3745 7.26559 9.86619C7.60101 9.41602 8.08193 8.66187 8.39719 8.15669C8.1684 9.58196 7.65514 12.7857 7.56622 13.3941C7.30375 15.0508 7.15635 16.2567 7.15635 17.077C7.15635 17.8974 7.50068 18.4789 8.23887 18.4789C8.97706 18.4789 9.50171 17.9377 9.94481 17.1995C10.5516 16.1662 11.4209 14.411 11.9295 13.3614C12.4253 12.345 13.2398 10.6446 13.608 9.87466C13.3904 11.5818 12.7855 16.4113 12.7991 17.2324C12.8154 17.9869 13.1108 18.4789 13.8161 18.4789C14.5214 18.4789 14.8331 18.118 15.4891 17.0684C16.1741 16.0044 17.6799 13.28 18.4014 11.9635C18.3308 12.6067 18.2304 13.5722 18.1462 14.5754C18.0643 15.4446 17.9985 16.4124 18.0151 16.9373C18.0314 17.4623 18.1628 17.8888 18.4416 18.1839C18.704 18.4626 19.0813 18.6103 19.5404 18.6103C20.0601 18.6103 20.4097 18.4626 20.7543 18.1839C21.0331 17.9706 21.3229 17.6469 21.7282 17.1352C22.1581 16.593 22.8713 15.5489 23.231 14.9197C23.5907 14.2904 24 13.5901 24 13.0217C24 12.4534 23.6624 12.1109 23.1507 12.1109C22.5547 12.1109 22.2307 12.5743 21.9027 13.1156C21.5475 13.7029 20.8536 14.8291 20.0511 16.0097C20.1505 14.5349 20.3634 11.306 20.4257 9.80188Z"/></svg>`,
  antigravity: `<svg viewBox="0 0 207 207" fill="none" aria-hidden="true"><mask id="agy_m__ID__" style="mask-type:alpha" maskUnits="userSpaceOnUse" x="14" y="21" width="178" height="165"><path d="M175.277 181.636C185.19 189.071 200.06 184.115 186.429 170.484C145.536 130.83 154.211 21.7824 103.404 21.7824C52.598 21.7824 61.2723 130.83 20.3794 170.484C5.50927 185.354 21.6186 189.071 31.532 181.636C69.9465 155.614 67.4682 109.764 103.404 109.764C139.341 109.764 136.862 155.614 175.277 181.636Z" fill="white"/></mask><g mask="url(#agy_m__ID__)"><g filter="url(#agy_f0__ID__)"><ellipse cx="48.4073" cy="56.9522" rx="48.4073" ry="56.9522" transform="matrix(-0.112784 0.99362 -0.99362 -0.112781 125.451 -50.4012)" fill="#FFE432"/></g><g filter="url(#agy_f1__ID__)"><ellipse cx="189.699" cy="57.2113" rx="62.6685" ry="64.0462" transform="rotate(76.9243 189.699 57.2113)" fill="#FC413D"/></g><g filter="url(#agy_f2__ID__)"><ellipse cx="3.91232" cy="71.109" rx="65.4966" ry="84.8483" transform="rotate(74.1257 3.91232 71.109)" fill="#00B95C"/></g><g filter="url(#agy_f3__ID__)"><ellipse cx="3.91232" cy="71.109" rx="65.4966" ry="84.8483" transform="rotate(74.1257 3.91232 71.109)" fill="#00B95C"/></g><g filter="url(#agy_f4__ID__)"><ellipse cx="8.56518" cy="73.714" rx="64.1966" ry="70.6746" transform="rotate(45.6065 8.56518 73.714)" fill="#00B95C"/></g><g filter="url(#agy_f5__ID__)"><ellipse cx="145.653" cy="205.274" rx="61.6425" ry="59.3594" transform="rotate(76.9243 145.653 205.274)" fill="#3186FF"/></g><g filter="url(#agy_f6__ID__)"><ellipse cx="71.3047" cy="75.2095" rx="71.3047" ry="75.2095" transform="matrix(-0.409539 0.912293 -0.912294 -0.409537 199.817 -49.6213)" fill="#FBBC04"/></g><g filter="url(#agy_f7__ID__)"><path d="M-9.81393 300.598C-48.8579 285.271 17.8672 159.164 34.4594 116.899C51.0516 74.6342 96.1536 52.7971 135.198 68.1246C174.242 83.4522 220.519 167.874 203.927 210.139C187.335 252.404 29.23 315.926 -9.81393 300.598Z" fill="#3186FF"/></g><g filter="url(#agy_f8__ID__)"><path d="M226.758 143.638C216.305 155.838 189.027 149.617 165.831 129.743C142.634 109.868 132.304 83.867 142.757 71.667C153.209 59.4669 180.487 65.6881 203.684 85.5624C226.88 105.437 237.211 131.438 226.758 143.638Z" fill="#749BFF"/></g><g filter="url(#agy_f9__ID__)"><ellipse cx="181.461" cy="33.1492" rx="93.9817" ry="58.4218" transform="rotate(34.0763 181.461 33.1492)" fill="#FC413D"/></g><g filter="url(#agy_f10__ID__)"><ellipse cx="34.6362" cy="45.4552" rx="50.3612" ry="29.2875" transform="rotate(112.516 34.6362 45.4552)" fill="#FFEE48"/></g></g><defs><filter id="agy_f0__ID__" x="-9.66333" y="-73.4677" width="146.133" height="129.483" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feFlood flood-opacity="0" result="BackgroundImageFix"/><feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape"/><feGaussianBlur stdDeviation="8.10535" result="blur"/></filter><filter id="agy_f1__ID__" x="47.3387" y="-83.9129" width="284.721" height="282.248" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feFlood flood-opacity="0" result="BackgroundImageFix"/><feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape"/><feGaussianBlur stdDeviation="39.1851" result="blur"/></filter><filter id="agy_f2__ID__" x="-146.284" y="-62.6694" width="300.391" height="267.557" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feFlood flood-opacity="0" result="BackgroundImageFix"/><feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape"/><feGaussianBlur stdDeviation="33.3112" result="blur"/></filter><filter id="agy_f3__ID__" x="-146.284" y="-62.6694" width="300.391" height="267.557" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feFlood flood-opacity="0" result="BackgroundImageFix"/><feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape"/><feGaussianBlur stdDeviation="33.3112" result="blur"/></filter><filter id="agy_f4__ID__" x="-125.64" y="-60.3535" width="268.41" height="268.135" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feFlood flood-opacity="0" result="BackgroundImageFix"/><feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape"/><feGaussianBlur stdDeviation="33.3112" result="blur"/></filter><filter id="agy_f5__ID__" x="22.8499" y="80.4218" width="245.606" height="249.703" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feFlood flood-opacity="0" result="BackgroundImageFix"/><feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape"/><feGaussianBlur stdDeviation="31.6554" result="blur"/></filter><filter id="agy_f6__ID__" x="-29.9644" y="-144.74" width="263.932" height="258.738" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feFlood flood-opacity="0" result="BackgroundImageFix"/><feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape"/><feGaussianBlur stdDeviation="28.6888" result="blur"/></filter><filter id="agy_f7__ID__" x="-73.1258" y="11.985" width="331.76" height="342.19" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feFlood flood-opacity="0" result="BackgroundImageFix"/><feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape"/><feGaussianBlur stdDeviation="25.6203" result="blur"/></filter><filter id="agy_f8__ID__" x="92.8269" y="19.5709" width="183.861" height="176.163" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feFlood flood-opacity="0" result="BackgroundImageFix"/><feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape"/><feGaussianBlur stdDeviation="22.9254" result="blur"/></filter><filter id="agy_f9__ID__" x="58.2661" y="-77.0932" width="246.39" height="220.485" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feFlood flood-opacity="0" result="BackgroundImageFix"/><feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape"/><feGaussianBlur stdDeviation="19.3633" result="blur"/></filter><filter id="agy_f10__ID__" x="-46.5224" y="-50.3416" width="162.317" height="191.594" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feFlood flood-opacity="0" result="BackgroundImageFix"/><feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape"/><feGaussianBlur stdDeviation="23.9654" result="blur"/></filter></defs></svg>`,
  nvidia: `<svg viewBox="0 0 351 259" aria-hidden="true"><path fill="#76B900" fill-rule="evenodd" d="M114.4 0.4L269.6 0.4L269.6 164.6L115.1 164.9L114.0 163.0L114.0 148.0L115.1 146.1L133.0 146.0L149.9 143.9L165.9 140.9L191.9 133.9L209.7 127.7L233.7 116.7L247.7 107.7L250.6 104.3L243.7 99.3L223.0 88.1L190.7 112.7L167.7 124.7L142.9 131.9L135.0 133.0L115.1 132.9L114.4 132.6L114.1 131.9L113.6 119.4L96.3 112.7L84.8 104.3L73.3 89.7L66.1 73.9L66.1 73.1L66.3 72.3L69.8 68.8L83.3 59.3L96.3 53.3L113.3 49.3L113.6 35.4L108.0 35.0L102.1 36.1L85.3 41.3L67.3 51.3L56.8 59.8L50.7 66.7L47.3 70.3L47.1 71.1L47.1 71.9L55.3 89.7L60.3 97.7L67.8 107.3L75.8 115.3L87.3 123.7L100.3 129.7L113.3 132.8L113.9 143.9L113.6 144.6L112.9 144.9L109.0 145.0L86.3 138.7L72.3 131.7L56.8 120.3L41.8 104.3L32.3 90.7L24.3 75.7L22.1 69.9L22.8 67.8L41.3 52.3L58.3 41.3L86.3 28.3L107.1 23.1L113.6 23.4L114.1 32.9L114.4 33.6L115.1 33.9L132.9 35.1L141.7 37.3L155.7 43.3L172.3 54.8L184.3 66.8L185.6 69.8L175.3 82.3L163.3 93.3L152.7 100.7L140.7 106.7L131.0 109.0L120.1 108.9L114.3 106.7L113.6 62.4L108.1 62.1L100.3 64.3L92.8 68.8L86.3 75.3L90.3 85.7L96.3 94.7L106.3 103.7L113.6 107.4L114.4 118.6L120.0 120.0L137.9 118.9L151.7 114.7L162.7 109.7L175.7 101.7L189.3 91.3L208.3 73.3L211.6 68.8L208.3 63.8L191.7 48.3L175.7 37.3L161.7 30.3L149.9 26.1L136.9 23.1L114.4 21.6ZM115.1 49.1L114.0 51.0L114.4 61.6L123.7 64.3L129.3 67.8L133.7 72.3L142.3 85.7L144.7 85.7L154.3 77.3L163.6 69.3L162.3 66.8L153.7 59.3L145.7 54.3L133.9 50.1L128.0 49.0Z"/><path fill="currentColor" fill-rule="evenodd" d="M0.4 194.4L37.9 194.1L47.7 196.3L55.3 200.8L59.7 207.3L61.9 215.1L61.6 255.6L45.4 255.6L45.0 226.0L44.9 221.1L43.7 216.3L39.7 211.3L33.9 209.1L18.4 209.4L17.9 254.9L16.0 256.0L0.4 255.6ZM65.4 194.4L83.6 194.4L97.3 241.6L100.9 232.9L112.4 194.4L129.6 194.4L126.7 204.7L109.6 255.6L86.1 255.9L84.3 254.7L67.1 201.9ZM138.3 194.3L153.0 194.0L154.9 195.1L155.0 254.0L153.9 255.9L139.0 256.0L137.1 254.9L137.0 197.0ZM166.4 194.4L196.0 194.0L203.9 195.1L214.7 199.3L219.3 203.8L221.7 207.3L224.9 217.1L225.0 233.0L221.7 244.7L218.3 249.3L211.7 253.7L202.9 255.9L166.4 255.6ZM234.4 194.4L249.0 194.0L250.9 195.1L250.6 255.6L236.0 256.0L234.1 254.9ZM283.3 194.3L305.6 194.4L328.7 251.3L329.6 255.6L312.3 255.7L308.7 246.3L308.3 245.8L307.7 245.3L305.0 245.0L280.1 245.1L278.3 247.3L275.6 255.6L258.4 255.7L280.3 199.3ZM293.8 206.4L283.4 233.3L283.4 233.7L284.1 233.9L293.0 234.0L302.9 233.9L303.6 233.6L303.9 233.0ZM184.1 208.1L183.0 210.0L183.4 242.6L193.9 242.9L203.3 239.3L206.7 234.7L207.9 230.9L207.9 220.1L205.7 214.3L201.7 210.3L195.9 208.1Z"/></svg>`,
};

let badgeSeq = 0;

function harnessBadge(key) {
  const labels = { pi: 'Pi', claude: 'Claude Code', codex: 'Codex', muse: 'Muse Code', antigravity: 'Antigravity', nvidia: 'NVIDIA' };
  const raw = HARNESS_SVGS[key] || '';
  const svg = raw.includes('__ID__') ? raw.replaceAll('__ID__', `_${++badgeSeq}`) : raw;
  return `<span class="ap-badge-icon ap-badge-icon--${key}" title="${labels[key] || key}">${svg}</span>`;
}

function renderThemedImg(src, alt, { loading = 'lazy' } = {}) {
  const darkSrc = src.replace(/(\.[a-z]+)$/i, '-dark$1');
  const loadAttr = loading ? ` loading="${loading}"` : '';
  return `<img class="theme-img theme-img--light" src="${escapeHtml(src)}" alt="${escapeHtml(alt)}"${loadAttr}><img class="theme-img theme-img--dark" src="${escapeHtml(darkSrc)}" alt="${escapeHtml(alt)}"${loadAttr}>`;
}

function renderHead({ title, description, canonicalPath, brand }) {
  const fullTitle = title === 'Agent Profiler'
    ? 'Agent Profiler — Full-stack profiling for agentic workloads'
    : `${title} — Agent Profiler`;
  const desc = description ||
    'Holistic profiling and observability for agentic workloads, built on Perfetto. From user prompts and subagents to SGLang inference and GPU kernels.';
  const canonical = `${SITE_URL}${canonicalPath}`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(fullTitle)}</title>
  <meta name="description" content="${escapeHtml(desc)}">
  <meta property="og:title" content="${escapeHtml(fullTitle)}">
  <meta property="og:site_name" content="Agent Profiler">
  <meta property="og:type" content="website">
  <meta property="og:description" content="${escapeHtml(desc)}">
  <meta property="og:url" content="${escapeHtml(canonical)}">
  <meta property="og:image" content="${SITE_URL}/assets/images/inference-kernels.png">
  <meta name="twitter:card" content="summary_large_image">
  <link rel="canonical" href="${escapeHtml(canonical)}">
  <link rel="icon" type="image/svg+xml" href="/assets/agentprof-icon.svg">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Roboto:wght@400;500;700&family=Roboto+Mono:wght@400;500;600&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/assets/style.css">
  <script>
    (function () {
      var saved = localStorage.getItem('ap-theme');
      if (saved === 'dark' || (!saved && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches)) {
        document.documentElement.setAttribute('data-theme', 'dark');
      }
    })();
  </script>
</head>`;
}

function renderHeader({ section, brand }) {
  const inDocs = section === 'docs';
  const inExamples = section === 'examples';
  const brandHref = inDocs ? '/docs/' : '/';
  const brandSub = inDocs
    ? '<span class="site-header__badge">Docs</span>'
    : inExamples
      ? '<span class="site-header__badge">Examples</span>'
      : '';

  return `<header class="site-header">
  <div class="site-header__inner">
    <div class="site-header__brand">
      <a href="${brandHref}" class="site-header__logo" aria-label="Agent Profiler${inDocs ? ' Docs' : ''}">
        ${brand.logoSvg}
      </a>
      ${brandSub}
    </div>

    ${inDocs ? `<div class="site-search" id="search">
      <svg class="site-search__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
      <input id="search-box" type="search" placeholder="Search docs…" autocomplete="off" aria-label="Search documentation">
      <kbd class="site-search__kbd" aria-hidden="true">/</kbd>
      <div id="search-res" class="site-search__results" role="listbox"></div>
    </div>` : ''}

    <nav class="site-nav" aria-label="Primary">
      ${inDocs ? '<a href="/">Home</a>' : `<a href="/docs/"${inDocs ? ' class="is-active"' : ''}>Docs</a>`}
      <a href="/examples/"${inExamples ? ' class="is-active"' : ''}>Examples</a>
      <a href="/docs/ai-skills">AI Skill</a>
      <a href="${REPO_URL}" target="_blank" rel="noopener">GitHub</a>
      <a href="${UI_URL}/" class="site-nav__cta" target="_blank" rel="noopener">
        Open UI
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M5 11 11 5M6 5h5v5"/></svg>
      </a>
      <button type="button" class="theme-toggle" id="theme-toggle" aria-label="Toggle dark mode" title="Toggle light/dark theme">
        <svg class="icon-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41"/></svg>
        <svg class="icon-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>
      </button>
    </nav>

    <button type="button" class="site-header__menu" id="mobile-menu-btn" aria-label="Toggle navigation" aria-expanded="false">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/></svg>
    </button>
  </div>
</header>`;
}

function renderFooter({ brand, compact = false }) {
  if (compact) {
    return `<footer class="docs-footer">
  <p>
    Agent Profiler is open-source under the <a href="${REPO_URL}/blob/main/LICENSE" target="_blank" rel="noopener">Apache 2.0 License</a>
    and built on <a href="https://perfetto.dev/" target="_blank" rel="noopener">Perfetto</a>.
    <span class="docs-footer__sep">·</span>
    <a href="${UI_URL}/" target="_blank" rel="noopener">ui.agentprof.dev</a>
    <span class="docs-footer__sep">·</span>
    <a href="${REPO_URL}" target="_blank" rel="noopener">GitHub</a>
  </p>
</footer>`;
  }

  return `<footer class="site-footer">
  <div class="site-footer__inner">
    <div class="site-footer__brand">
      <a href="/" class="site-footer__logo" aria-label="Agent Profiler">${brand.logoSvg}</a>
      <p>Holistic profiling and verifiable observability for agentic workloads. Built on Perfetto.</p>
    </div>
    <div class="site-footer__cols">
      <div>
        <h4>Platform</h4>
        <ul>
          <li><a href="${UI_URL}/" target="_blank" rel="noopener">Profiler UI</a></li>
          <li><a href="/examples/">Live Examples</a></li>
          <li><a href="/docs/ai-skills">AI Analysis Skills</a></li>
          <li><a href="/docs/evidence-reports">Evidence Reports</a></li>
        </ul>
      </div>
      <div>
        <h4>Documentation</h4>
        <ul>
          <li><a href="/docs/">Quickstart</a></li>
          <li><a href="/docs/investigating-agents">Exploring Traces</a></li>
          <li><a href="/docs/recording">Recording &amp; Privacy</a></li>
          <li><a href="/docs/sql-modules">PerfettoSQL Modules</a></li>
        </ul>
      </div>
      <div>
        <h4>Project</h4>
        <ul>
          <li><a href="${REPO_URL}" target="_blank" rel="noopener">GitHub Repository</a></li>
          <li><a href="${REPO_URL}/releases" target="_blank" rel="noopener">Releases &amp; Skill ZIP</a></li>
          <li><a href="${REPO_URL}/blob/main/CONTRIBUTING.md" target="_blank" rel="noopener">Contributing</a></li>
          <li><a href="https://perfetto.dev/" target="_blank" rel="noopener">Built on Perfetto</a></li>
        </ul>
      </div>
    </div>
  </div>
  <div class="site-footer__bottom">
    <span>Licensed under <a href="${REPO_URL}/blob/main/LICENSE" target="_blank" rel="noopener">Apache 2.0</a></span>
    <span>Agent-first · Zero trace uploads required</span>
  </div>
</footer>`;
}

// ---------------------------------------------------------------------------
// Landing Page (index.html)
// ---------------------------------------------------------------------------
export function renderHomePage({ brand }) {
  const featured = BUNDLED_EXAMPLES.filter((e) => e.featured);

  return `${renderHead({
    title: 'Agent Profiler',
    description:
      'Holistic profiling for agentic workloads, built on Perfetto. From user prompts and subagents to SGLang inference steps and GPU kernels — designed for agents to investigate and humans to verify.',
    canonicalPath: '/',
    brand,
  })}
<body class="page-home">
${renderHeader({ section: 'home', brand })}

<main class="site-content">
  <!-- HERO BANNER -->
  <div class="section-wrapper section-wrapper--hero">
    <section class="hero">
      <div class="hero__eyebrow">
        <span class="hero__dot"></span>
        <span>Open-Source &middot; Agent-First &middot; Built on Perfetto</span>
      </div>
      <h1>Full-stack profiling for <span>agentic workloads</span></h1>
      <p class="hero__subtitle">
        From a user prompt to events inside a GPU kernel. Built for coding agents to investigate complex systems autonomously&mdash;and produce interactive visual evidence humans can verify.
      </p>
      <div class="hero__actions">
        <a href="${UI_URL}/" class="btn btn--primary" target="_blank" rel="noopener">
          Open ui.agentprof.dev
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M5 11 11 5M6 5h5v5"/></svg>
        </a>
        <a href="${UI_URL}/#!/agentprof?agentprof_example=glimmer" class="btn btn--secondary" target="_blank" rel="noopener">
          <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path d="M6.5 4.8a1 1 0 0 1 1.52-.85l7.8 4.85a1 1 0 0 1 0 1.7l-7.8 4.85A1 1 0 0 1 6.5 14.5V4.8z"/></svg>
          Explore workload in Profiler UI
        </a>
        <a href="/docs/" class="btn btn--ghost">Get Started →</a>
      </div>

      <!-- INTERACTIVE END-TO-END TRACE ARCHITECTURE FIGURE -->
      <div class="hero-diagram" data-hero-diagram>
        <div class="hero-diagram__header">
          <div class="hero-diagram__title">
            <span class="hero-diagram__pulse"></span>
            <span>One unified Perfetto timeline across every layer of an agent run</span>
          </div>
          <div class="hero-diagram__harnesses" aria-label="Supported harnesses">
            <span class="hero-chip">${harnessBadge('pi')} Pi</span>
            <span class="hero-chip">${harnessBadge('claude')} Claude Code</span>
            <span class="hero-chip">${harnessBadge('codex')} Codex</span>
            <span class="hero-chip">${harnessBadge('muse')} Muse Code</span>
            <span class="hero-chip">${harnessBadge('antigravity')} Antigravity</span>
          </div>
        </div>

        <div class="hero-diagram__grid">
          <div class="hero-stack" role="tablist" aria-label="Profiling stack layers">
            <button type="button" class="stack-layer is-active" role="tab" aria-selected="true" data-layer="harness">
              <div class="stack-layer__meta">
                <span class="stack-layer__num">01</span>
                <div>
                  <strong>Agent Harness</strong>
                  <span class="stack-layer__sub">Turns · Model responses · Tools · Cost · Context &amp; cache</span>
                </div>
              </div>
              <div class="stack-layer__bars" aria-hidden="true">
                <span class="tbar tbar--model" style="left:1.5%;width:27%">Response 1.65s</span>
                <span class="tbar tbar--tool" style="left:30%;width:12%">Edit</span>
                <span class="tbar tbar--model" style="left:43.5%;width:29%">Response 5.91s</span>
                <span class="tbar tbar--overlap" style="left:74%;width:24.5%">Subagent ∥</span>
              </div>
            </button>

            <button type="button" class="stack-layer" role="tab" aria-selected="false" data-layer="os">
              <div class="stack-layer__meta">
                <span class="stack-layer__num">02</span>
                <div>
                  <strong>OS &amp; Runtime</strong>
                  <span class="stack-layer__sub">Perfetto tracebox · CPU sched · Perf callstacks · D-state I/O · RSS</span>
                </div>
              </div>
              <div class="stack-layer__bars" aria-hidden="true">
                <span class="tbar tbar--sys" style="left:1.5%;width:21%">CPU 1.11s</span>
                <span class="tbar tbar--warn" style="left:24%;width:17%">D-state</span>
                <span class="tbar tbar--sys" style="left:42.5%;width:27%">Children 637ms</span>
                <span class="tbar tbar--teal" style="left:71%;width:27.5%">179 perf stacks</span>
              </div>
            </button>

            <button type="button" class="stack-layer" role="tab" aria-selected="false" data-layer="inference">
              <div class="stack-layer__meta">
                <span class="stack-layer__num">03</span>
                <div>
                  <strong>Inference Server</strong>
                  <span class="stack-layer__sub">SGLang · Request ID link · Prefill &amp; Decode · CUDA Graphs</span>
                </div>
              </div>
              <div class="stack-layer__bars" aria-hidden="true">
                <span class="tbar tbar--model" style="left:1.5%;width:28%">Prefill #5497</span>
                <span class="tbar tbar--teal" style="left:31%;width:21%">Decode 1</span>
                <span class="tbar tbar--teal" style="left:53.5%;width:21%">Decode 2</span>
                <span class="tbar tbar--overlap" style="left:76%;width:22.5%">CUDA Graph</span>
              </div>
            </button>

            <button type="button" class="stack-layer" role="tab" aria-selected="false" data-layer="gpu">
              <div class="stack-layer__meta">
                <span class="stack-layer__num">04</span>
                <div>
                  <strong>GPU Kernels &amp; Telemetry</strong>
                  <span class="stack-layer__sub">NVIDIA H100 / AMD · Stages · Operators · Power &amp; Temp</span>
                </div>
              </div>
              <div class="stack-layer__bars" aria-hidden="true">
                <span class="tbar tbar--gpu" style="left:1.5%;width:53%">Dense FFN 76.2% · nvjet_sm90</span>
                <span class="tbar tbar--model" style="left:56%;width:30%">Attention 22.8%</span>
                <span class="tbar tbar--warn" style="left:87.5%;width:11%">LM</span>
              </div>
            </button>
          </div>

          <div class="hero-consumers">
            <div class="hero-arrow" aria-hidden="true">
              <svg viewBox="0 0 44 220" fill="none">
                <defs>
                  <linearGradient id="apFlowGrad" x1="4" y1="0" x2="40" y2="0" gradientUnits="userSpaceOnUse">
                    <stop stop-color="#3979e8"/>
                    <stop offset="1" stop-color="#18a389"/>
                  </linearGradient>
                </defs>
                <path d="M5 28 C22 28, 22 110, 39 110" stroke="url(#apFlowGrad)" stroke-width="2"/>
                <path d="M5 82 C22 82, 22 110, 39 110" stroke="url(#apFlowGrad)" stroke-width="2"/>
                <path d="M5 138 C22 138, 22 110, 39 110" stroke="url(#apFlowGrad)" stroke-width="2"/>
                <path d="M5 192 C22 192, 22 110, 39 110" stroke="url(#apFlowGrad)" stroke-width="2"/>
                <circle cx="5" cy="28" r="3.2" fill="#3979e8"/>
                <circle cx="5" cy="82" r="3.2" fill="#18a389"/>
                <circle cx="5" cy="138" r="3.2" fill="#3979e8"/>
                <circle cx="5" cy="192" r="3.2" fill="#7259c9"/>
                <circle cx="39" cy="110" r="3.6" fill="#18a389"/>
              </svg>
            </div>

            <div class="consumer-cards">
              <div class="consumer-card consumer-card--agent">
                <div class="consumer-card__head">
                  <span class="consumer-card__tag">1 · Coding Agent</span>
                  <code>Perfetto SQL skill</code>
                </div>
                <p>Queries <code>dev.agentprof.*</code> &amp; <code>org.pytorch.*</code> in an optimize-and-re-record loop, emitting dual evidence reports.</p>
              </div>
              <div class="consumer-flow-arrow" aria-hidden="true">
                <span class="consumer-flow-dot"></span>
                <span class="consumer-flow-line"></span>
                <span class="consumer-flow-pill">agent + human evidence</span>
                <span class="consumer-flow-line"></span>
                <span class="consumer-flow-dot consumer-flow-dot--blue"></span>
              </div>
              <div class="consumer-card consumer-card--human">
                <div class="consumer-card__head">
                  <span class="consumer-card__tag">2 · Verify &amp; Review</span>
                  <code>Agent · HTML · UI</code>
                </div>
                <p>Verifying agents check structured evidence first; humans review offline HTML reports and drill into <code>ui.agentprof.dev</code> when needed.</p>
              </div>
            </div>
          </div>
        </div>

        <div class="hero-diagram__inspector" id="hero-inspector" aria-live="polite">
          <code class="hero-inspector__mod">dev.agentprof.turns</code>
          <span class="hero-inspector__text">Follow each prompt through streamed responses, TTFT, USD cost, scripted tools, context &amp; cache reuse, and parallel subagents.</span>
        </div>
      </div>
    </section>
  </div>

  <!-- 4-COLUMN HIGHLIGHTS BAR (Perfetto-style anchor strip) -->
  <div class="section-wrapper section-wrapper--highlights">
    <section class="home-highlights" aria-label="Core capabilities">
      <a href="#agent-analysis" class="highlight-tile">
        <span class="highlight-tile__icon">
          <svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <rect x="6" y="7" width="28" height="22" rx="4"/>
            <path d="m12 15 4 3-4 3m7 0h7"/>
            <path d="M14 33h12M20 29v4"/>
          </svg>
        </span>
        <strong>Agent-First Analysis</strong>
        <span>Perfetto SQL skill</span>
      </a>
      <a href="#evidence" class="highlight-tile">
        <span class="highlight-tile__icon">
          <svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <path d="M9 6h15l7 7v21a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z"/>
            <path d="M24 6v7h7"/>
            <path d="M12 24v5m6-9v9m6-6v6"/>
          </svg>
        </span>
        <strong>Verifiable Evidence</strong>
        <span>Offline HTML reports</span>
      </a>
      <a href="#capture" class="highlight-tile">
        <span class="highlight-tile__icon">
          <svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <rect x="5" y="7" width="30" height="7" rx="2"/>
            <rect x="5" y="17" width="22" height="7" rx="2"/>
            <rect x="13" y="27" width="22" height="7" rx="2"/>
            <path d="M10 14v3m18 7v3" stroke-dasharray="2 2"/>
          </svg>
        </span>
        <strong>Full-Stack Capture</strong>
        <span>Harness, OS &amp; GPU</span>
      </a>
      <a href="#viewer" class="highlight-tile">
        <span class="highlight-tile__icon">
          <svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <rect x="4" y="6" width="32" height="24" rx="4"/>
            <path d="M4 13h32"/>
            <path d="M10 23h5l3-5 4 8 3-5h5"/>
            <path d="M15 34h10"/>
          </svg>
        </span>
        <strong>Interactive Profiler UI</strong>
        <span>Browser WASM · No uploads</span>
      </a>
    </section>
  </div>

  <!-- SECTION 1: COMBINED AGENT-FIRST INVESTIGATION (Architecture + Skill + Prompt) -->
  <div class="section-wrapper section-wrapper--alt">
    <section class="agent-first-section" id="agent-analysis">
      <div class="section-heading">
        <span class="section-kicker">Agent-First Investigation</span>
        <h2>Built for agents to profile, optimize, and verify</h2>
        <p>Instead of manually scrubbing timelines, your coding agent queries unified Perfetto traces via SQL, iterates on fixes in a loop, and leaves verifiable evidence for both agents and humans.</p>
      </div>

      <figure class="workflow-band__figure">
        ${brand.diagrams.architecture}
      </figure>

      <div class="agent-first-grid">
        <div class="home-section__visual">
          <div class="agent-card">
            <div class="agent-card__bar">
              <span class="window-dots" aria-hidden="true"><i></i><i></i><i></i></span>
              <span class="agent-card__label">Prompt your coding agent</span>
              <span class="agent-card__pill">agentprof skill</span>
            </div>
            <blockquote class="agent-card__prompt">
              &ldquo;Take a holistic look at the agent workloads in these traces. Rank the best opportunities to reduce end-to-end latency. For each one, explain what to change, how much time it could save, and what evidence supports that estimate. Write a static HTML report I can verify.&rdquo;
            </blockquote>
            <div class="agent-card__trace">
              <div class="agent-step">
                <span class="agent-step__badge">SQL</span>
                <code>INCLUDE PERFETTO MODULE dev.agentprof.inference;</code>
              </div>
              <div class="agent-step">
                <span class="agent-step__badge agent-step__badge--teal">TP</span>
                <span>Matched 5 responses → 15 SGLang steps · 312 Dense FFN kernels (74.5% prefill share)</span>
              </div>
              <div class="agent-step">
                <span class="agent-step__badge agent-step__badge--violet">EVIDENCE</span>
                <span>Emitted verified <strong>agent + human reports</strong> — 100% SQL-backed, zero fabricated numbers</span>
              </div>
            </div>

            <div class="skill-install" data-tab-group="skill-install">
              <div class="skill-install__tabs" role="tablist" aria-label="Install AI skill for your agent">
                <button type="button" class="mini-tab is-active" role="tab" aria-selected="true" data-tab="claude">${harnessBadge('claude')} Claude Code</button>
                <button type="button" class="mini-tab" role="tab" aria-selected="false" data-tab="codex">${harnessBadge('codex')} Codex</button>
                <button type="button" class="mini-tab" role="tab" aria-selected="false" data-tab="muse">${harnessBadge('muse')} Muse Code</button>
                <button type="button" class="mini-tab" role="tab" aria-selected="false" data-tab="antigravity">${harnessBadge('antigravity')} Antigravity</button>
                <button type="button" class="mini-tab" role="tab" aria-selected="false" data-tab="pi">${harnessBadge('pi')} Pi</button>
              </div>
              <div class="skill-install__panel is-active" data-panel="claude">
                <pre><code>claude plugin marketplace add dreveman/agentprof
claude plugin install agentprof-skill@agentprof</code></pre>
                <button type="button" class="copy-inline" data-copy="claude plugin marketplace add dreveman/agentprof&#10;claude plugin install agentprof-skill@agentprof" aria-label="Copy install commands">Copy</button>
              </div>
              <div class="skill-install__panel" data-panel="codex">
                <pre><code>codex plugin marketplace add dreveman/agentprof
codex plugin add agentprof-skill@agentprof</code></pre>
                <button type="button" class="copy-inline" data-copy="codex plugin marketplace add dreveman/agentprof&#10;codex plugin add agentprof-skill@agentprof" aria-label="Copy install commands">Copy</button>
              </div>
              <div class="skill-install__panel" data-panel="muse">
                <pre><code>muse plugins marketplace add agentprof-skill 'dreveman/agentprof#ai-agents'
muse plugins install agentprof-skill@agentprof-skill</code></pre>
                <button type="button" class="copy-inline" data-copy="muse plugins marketplace add agentprof-skill 'dreveman/agentprof#ai-agents'&#10;muse plugins install agentprof-skill@agentprof-skill" aria-label="Copy install commands">Copy</button>
              </div>
              <div class="skill-install__panel" data-panel="antigravity">
                <pre><code>agy plugin install https://github.com/dreveman/agentprof/tree/ai-agents/plugins/agentprof-skill</code></pre>
                <button type="button" class="copy-inline" data-copy="agy plugin install https://github.com/dreveman/agentprof/tree/ai-agents/plugins/agentprof-skill" aria-label="Copy install command">Copy</button>
              </div>
              <div class="skill-install__panel" data-panel="pi">
                <pre><code>pi install git:github.com/dreveman/agentprof@ai-agents</code></pre>
                <button type="button" class="copy-inline" data-copy="pi install git:github.com/dreveman/agentprof@ai-agents" aria-label="Copy install command">Copy</button>
              </div>
            </div>
          </div>
        </div>

        <div class="home-section__content">
          <div class="home-item">
            <div class="home-item__icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M4 7h16M4 12h10M4 17h7m9-4 3 3-3 3"/></svg>
            </div>
            <h3>Guided investigation workflows</h3>
            <p>Covers slow runs, USD cost breakdowns, prompt cache reuse, TTFT and throughput, SGLang inference steps, tools and delegation, context pressure, runtime CPU/memory, A/B comparisons, and PyTorch Profiler GPU kernels.</p>
          </div>
          <div class="home-item">
            <div class="home-item__icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 1.66 3.58 3 8 3s8-1.34 8-3V6"/><path d="M4 12v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6"/></svg>
            </div>
            <h3>Same PerfettoSQL modules as the UI</h3>
            <p>Both your agent and <code>ui.agentprof.dev</code> query the shared <code>dev.agentprof.*</code> and <code>org.pytorch.*</code> stdlib—so agent findings match what you see on screen.</p>
          </div>
          <div class="home-item">
            <div class="home-item__icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M12 2 3 7l9 5 9-5-9-5Z"/><path d="m3 12 9 5 9-5"/><path d="m3 17 9 5 9-5"/></svg>
            </div>
            <h3>Works alongside Perfetto&rsquo;s own skill</h3>
            <p>Ships a verified native Trace Processor launcher with no checkout or UI needed. Runs next to upstream Perfetto&rsquo;s Android and Linux workflows.</p>
          </div>
          <div class="home-section__cta">
            <a href="/docs/ai-skills" class="btn btn--primary">Explore AI Analysis Skills</a>
            <a href="/docs/sql-modules" class="btn btn--ghost">PerfettoSQL Modules</a>
          </div>
        </div>
      </div>
    </section>
  </div>

  <!-- SECTION 2: VERIFIABLE EVIDENCE REPORTS -->
  <div class="section-wrapper">
    <section class="home-section home-section--reverse" id="evidence">
      <div class="home-section__visual">
        <div class="report-preview">
          <div class="report-preview__chrome">
            <span class="window-dots" aria-hidden="true"><i></i><i></i><i></i></span>
            <span class="report-preview__url">glimmer-report.html &middot; Offline · Zero network requests</span>
            <span class="report-preview__sha">SHA-256 verified</span>
          </div>
          <div class="report-preview__body">
            <div class="report-preview__title">Why did this small fix take 59 seconds?</div>
            <div class="report-preview__meta">Pi with muse-glimmer-1.5 on SGLang and one H100 &middot; 1 turn</div>
            <p class="report-preview__prose">
              Pi fixed an LRU cache in six model responses and six tool calls. Model responses took
              <span class="ap-val" tabindex="0">58.8 s<span class="ap-val__tip"><code>SELECT models_only_ms / 1e3 FROM dev_agentprof_activity_summary</code></span></span>
              and tools took
              <span class="ap-val" tabindex="0">0.2 s<span class="ap-val__tip"><code>SELECT tools_only_ms / 1e3 FROM dev_agentprof_activity_summary</code></span></span>.
              Hover a number to inspect its exact PerfettoSQL query.
            </p>
            <div class="report-preview__widget" data-tab-group="evidence-shots">
              <div class="shot-tabs" role="tablist" aria-label="Evidence widget preview">
                <button type="button" class="mini-tab is-active" role="tab" aria-selected="true" data-tab="stages">&lt;ap-inference&gt; GPU Stages</button>
                <button type="button" class="mini-tab" role="tab" aria-selected="false" data-tab="overview">&lt;ap-activity&gt;, &lt;ap-cost&gt; &amp; &lt;ap-context&gt;</button>
              </div>
              <div class="shot-panel is-active" data-panel="stages">
                ${renderThemedImg('/assets/images/inference-stages.png', 'Summed GPU work per stage compared between a prefill step and two decode steps')}
              </div>
              <div class="shot-panel" data-panel="overview">
                ${renderThemedImg('/assets/images/agent-overview.png', 'Agent activity split, recorded USD cost, and context composition breakdown')}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="home-section__content">
        <span class="section-kicker">Verifiable Observability</span>
        <h2>Evidence reports built for agents and humans alike</h2>
        <div class="home-item">
          <div class="home-item__icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 15V9m5 6v-4m5 4V7"/></svg>
          </div>
          <h3>Paired agent &amp; human reports</h3>
          <p>Emit structured evidence so verifying agents can check gains and regressions first, alongside a single-file offline HTML report rendered with real <code>ui.agentprof.dev</code> widgets for human review.</p>
        </div>
        <div class="home-item">
          <div class="home-item__icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M9 12l2 2 4-4"/><circle cx="12" cy="12" r="9"/></svg>
          </div>
          <h3>Every number computed from the trace</h3>
          <p><code>&lt;ap-value&gt;</code> injects query results straight into sentences, fails the build if a query returns empty or errors, and shows the underlying SQL on hover.</p>
        </div>
        <div class="home-item">
          <div class="home-item__icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M12 3a7 7 0 0 0-7 7v4l-2 2h18l-2-2v-4a7 7 0 0 0-7-7Z"/><rect x="7" y="11" width="10" height="9" rx="2" fill="none"/></svg>
          </div>
          <h3>Offline, interactive, and privacy-conscious</h3>
          <p>Opens in any browser with no network requests and no trace file required. Rows still expand, tables still sort, and conversation content is stripped by default.</p>
        </div>
        <div class="home-section__cta">
          <a href="/docs/evidence-reports" class="btn btn--primary">How Evidence Reports Work</a>
          <a href="/examples/pi-review-cost/report.html" class="btn btn--ghost" target="_blank" rel="noopener">View Live Evidence Report ↗</a>
        </div>
      </div>
    </section>
  </div>

  <!-- SECTION 3: COMPARE RUNS & BASELINES -->
  <div class="section-wrapper section-wrapper--alt">
    <section class="home-section" id="comparison">
      <div class="home-section__visual">
        <div class="comparison-frame">
          ${brand.diagrams.comparison}
        </div>
      </div>

      <div class="home-section__content">
        <span class="section-kicker">A/B &amp; Baseline Comparison</span>
        <h2>Compare runs across harnesses, models, and fixes</h2>
        <div class="home-item">
          <div class="home-item__icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/></svg>
          </div>
          <h3>Merge traces from multiple sources</h3>
          <p>Built on Perfetto&rsquo;s multi-trace and multi-machine loading—open recordings from different harnesses, models, or hosts together in one unified workspace.</p>
        </div>
        <div class="home-item">
          <div class="home-item__icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M19 21 12 16 5 21V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>
          </div>
          <h3>Pin any session as a baseline</h3>
          <p>See absolute and percentage deltas for recorded window, USD cost, prompt &amp; output tokens, tokens/s, context usage, and tool calls directly across every session row.</p>
        </div>
        <div class="home-item">
          <div class="home-item__icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M9 12l2 2 4-4"/><circle cx="12" cy="12" r="9"/></svg>
          </div>
          <h3>Prove whether a change helped</h3>
          <p>Both coding agents and Evidence Reports reuse the same baseline diffing to compare before/after optimization loops without hand-computed spreadsheets.</p>
        </div>
        <div class="home-section__cta">
          <a href="${UI_URL}/#!/agentprof?agentprof_example=comparison" class="btn btn--primary" target="_blank" rel="noopener">Explore Pi vs Claude Code</a>
          <a href="/docs/investigating-agents#compare-runs-pin-a-baseline" class="btn btn--ghost">Comparison Guide</a>
        </div>
      </div>
    </section>
  </div>

  <!-- SECTION 4: FULL-STACK CAPTURE -->
  <div class="section-wrapper">
    <section class="home-section home-section--reverse" id="capture">
      <div class="home-section__visual">
        <div class="showcase-frame" data-tab-group="capture-shots">
          <div class="showcase-frame__bar">
            <div class="shot-tabs" role="tablist" aria-label="Full-stack capture views">
              <button type="button" class="mini-tab is-active" role="tab" aria-selected="true" data-tab="kernels">Prompt → GPU Kernels</button>
              <button type="button" class="mini-tab" role="tab" aria-selected="false" data-tab="turns">Turns &amp; OS Trace</button>
              <button type="button" class="mini-tab" role="tab" aria-selected="false" data-tab="sglang">SGLang CUDA Graphs</button>
            </div>
          </div>
          <div class="shot-panel is-active" data-panel="kernels">
            ${renderThemedImg('/assets/images/inference-kernels.png', 'Model response expanded to its reply, server tokens, prefill step, stages, operations and GPU kernels')}
            <div class="showcase-frame__caption">
              <span>Pi → SGLang Prefill #5497 → Dense FFN → <code>nvjet_sm90_tst</code></span>
              <a href="${UI_URL}/#!/agentprof?agentprof_example=glimmer" target="_blank" rel="noopener">Open in UI →</a>
            </div>
          </div>
          <div class="shot-panel" data-panel="turns">
            ${renderThemedImg('/assets/images/recorded-turns.png', 'Expanded Claude Code turn showing system CPU, runnable delay, D-state I/O, model responses and tool calls')}
            <div class="showcase-frame__caption">
              <span>Claude Code turn timeline paired with Linux <code>tracebox</code> CPU, runnable &amp; I/O stats</span>
              <a href="${UI_URL}/#!/agentprof?agentprof_example=claude" target="_blank" rel="noopener">Open in UI →</a>
            </div>
          </div>
          <div class="shot-panel" data-panel="sglang">
            ${renderThemedImg('/assets/images/pytorch-overview.png', 'Profile timeline showing SGLang scheduler calls and CUDA graph replays alongside GPU activity')}
            <div class="showcase-frame__caption">
              <span>SGLang scheduler overlapping GPU execution for 69.70 ms of a 74.97 ms window</span>
              <a href="${UI_URL}/#!/pytorch?agentprof_example=sglang" target="_blank" rel="noopener">Open in UI →</a>
            </div>
          </div>
        </div>
      </div>

      <div class="home-section__content">
        <span class="section-kicker">Holistic Capture</span>
        <h2>From a user prompt to events inside a GPU kernel</h2>
        <div class="home-item">
          <div class="home-item__icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><circle cx="18" cy="18" r="3"/><path d="M9 6h6M6 9v6a3 3 0 0 0 3 3h6"/></svg>
          </div>
          <h3>Native plugins for Pi, Claude Code, Codex, Muse &amp; Antigravity</h3>
          <p>Capture prompts, streamed TTFT, tool executions, codemode scripts, context composition, and multi-process subagent delegation flows into ordinary <code>.pftrace</code> files.</p>
        </div>
        <div class="home-item">
          <div class="home-item__icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 1v3m6-3v3M9 20v3m6-3v3M20 9h3m-3 6h3M1 9h3m-3 6h3"/></svg>
          </div>
          <h3>Correlate OS, inference engine &amp; silicon</h3>
          <p>Follow agent requests straight into SGLang prefill and decode steps, PyTorch operators, GPU kernels, and companion Linux CPU and I/O traces.</p>
        </div>
        <div class="home-item">
          <div class="home-item__icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M4 6h16M4 12h16M4 18h10"/><circle cx="18" cy="18" r="3"/></svg>
          </div>
          <h3>Multi-machine &amp; multi-trace merging</h3>
          <p>Traces recorded across separate harnesses, inference servers, and machines merge cleanly thanks to Perfetto&rsquo;s multi-trace and multi-machine support.</p>
        </div>
        <div class="home-section__cta">
          <a href="/docs/" class="btn btn--primary">Recording Quickstart</a>
          <a href="/docs/recording" class="btn btn--ghost">Recording Guide</a>
        </div>
      </div>
    </section>
  </div>

  <!-- SECTION 5: INTERACTIVE PROFILER UI -->
  <div class="section-wrapper section-wrapper--alt">
    <section class="home-section" id="viewer">
      <div class="home-section__visual">
        <div class="ui-showcase">
          <div class="ui-showcase__top">
            <div class="ui-showcase__tabs" aria-hidden="true">
              <span class="is-active">Summary</span>
              <span>Turns</span>
              <span>Tools</span>
              <span>Context</span>
              <span>Sessions</span>
              <span>Inference</span>
              <span>System</span>
              <span>Timeline</span>
            </div>
            <span class="ui-showcase__badge">WASM · In-Browser</span>
          </div>
          ${renderThemedImg('/assets/images/agent-overview.png', 'Agent Profiler Summary showing measured activity split and context composition')}
          <div class="ui-showcase__pills">
            <span><strong>Curated Agent Views</strong> &mdash; Summary, Turns, Context, Sessions, Inference &amp; System</span>
            <span><strong>Multi-Trace Workspace</strong> &mdash; merge traces from multiple sources and machines in one view</span>
            <span><strong>Intelletto Assistant</strong> &mdash; generate custom SQL charts &amp; tables on demand inside the UI</span>
          </div>
        </div>
      </div>

      <div class="home-section__content">
        <span class="section-kicker">Interactive Exploration</span>
        <h2>Interactive Profiler UI</h2>
        <div class="home-item">
          <div class="home-item__icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M3 12h4l3-7 4 14 3-7h4"/></svg>
          </div>
          <h3>Curated agent views + full Perfetto timeline</h3>
          <p>Jump straight into Summary, Turns, Scripted Tool Use, Context, Sessions, Inference, and System—or drop into Perfetto&rsquo;s timeline and SQL query bar at any time.</p>
        </div>
        <div class="home-item">
          <div class="home-item__icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8Z"/></svg>
          </div>
          <h3>Runs 100% in your browser via WebAssembly</h3>
          <p>Powered by Perfetto&rsquo;s WASM Trace Processor. Load multiple recordings together across harnesses and machines—with zero trace uploads.</p>
        </div>
        <div class="home-item">
          <div class="home-item__icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M4 19h16M7 15V9m5 6V5m5 10v-3"/></svg>
          </div>
          <h3>Custom SQL tabs with Intelletto</h3>
          <p>Ask the built-in Intelletto assistant to create custom tables, metric scorecards, and comparison bars backed by PerfettoSQL—complete with sorting, filters, and timeline links.</p>
        </div>
        <div class="home-section__cta">
          <a href="${UI_URL}/" class="btn btn--primary" target="_blank" rel="noopener">Open ui.agentprof.dev</a>
          <a href="/examples/" class="btn btn--ghost">Browse Live Examples</a>
        </div>
      </div>
    </section>
  </div>

  <!-- QUICKSTART STRIP -->
  <div class="section-wrapper">
    <section class="quickstart-band">
      <div class="section-heading">
        <span class="section-kicker">30-Second Quickstart</span>
        <h2>Record a run, hand it to an agent, or open it in the UI</h2>
        <p>Pick your coding harness below. Every recording is a standard Perfetto <code>.pftrace</code> archive.</p>
      </div>

      <div class="quickstart-box" data-tab-group="quickstart">
        <div class="quickstart-box__tabs" role="tablist" aria-label="Select coding harness">
          <button type="button" class="harness-tab is-active" role="tab" aria-selected="true" data-tab="pi">${harnessBadge('pi')} <span>Pi</span></button>
          <button type="button" class="harness-tab" role="tab" aria-selected="false" data-tab="claude">${harnessBadge('claude')} <span>Claude Code</span></button>
          <button type="button" class="harness-tab" role="tab" aria-selected="false" data-tab="codex">${harnessBadge('codex')} <span>Codex</span></button>
          <button type="button" class="harness-tab" role="tab" aria-selected="false" data-tab="muse">${harnessBadge('muse')} <span>Muse Code</span></button>
          <button type="button" class="harness-tab" role="tab" aria-selected="false" data-tab="antigravity">${harnessBadge('antigravity')} <span>Antigravity</span></button>
        </div>

        <div class="quickstart-panel is-active" data-panel="pi">
          <div class="quickstart-steps">
            <div class="qstep">
              <span class="qstep__num">1</span>
              <h3>Install recorder &amp; AI skill</h3>
              <div class="qstep__cmd">
                <code>pi install git:github.com/dreveman/agentprof@ai-agents</code>
                <button type="button" class="copy-inline" data-copy="pi install git:github.com/dreveman/agentprof@ai-agents">Copy</button>
              </div>
              <p>Includes both the Pi tracing extension and the <code>agentprof</code> analysis skill.</p>
            </div>
            <div class="qstep">
              <span class="qstep__num">2</span>
              <h3>Record your session</h3>
              <div class="qstep__cmd">
                <code>pi --tracing</code>
                <button type="button" class="copy-inline" data-copy="pi --tracing">Copy</button>
              </div>
              <p>Exit Pi to save, or press <kbd>Ctrl+Shift+T</kbd> / <code>/tracing start</code> to toggle interactively.</p>
            </div>
            <div class="qstep">
              <span class="qstep__num">3</span>
              <h3>Investigate or open UI</h3>
              <p>Ask Pi to profile the printed <code>.pftrace</code> and write an evidence report, or drag it into <a href="${UI_URL}/" target="_blank" rel="noopener">ui.agentprof.dev</a>.</p>
              <a href="${REPO_URL}/blob/main/packages/pi-tracing/README.md" class="qstep__link" target="_blank" rel="noopener">Pi extension guide →</a>
            </div>
          </div>
        </div>

        <div class="quickstart-panel" data-panel="claude">
          <div class="quickstart-steps">
            <div class="qstep">
              <span class="qstep__num">1</span>
              <h3>Install Claude Code plugins</h3>
              <div class="qstep__cmd">
                <code>claude plugin marketplace add dreveman/agentprof
claude plugin install agentprof@agentprof
claude plugin install agentprof-skill@agentprof</code>
                <button type="button" class="copy-inline" data-copy="claude plugin marketplace add dreveman/agentprof&#10;claude plugin install agentprof@agentprof&#10;claude plugin install agentprof-skill@agentprof">Copy</button>
              </div>
              <p>Requires Claude Code 2.1.289+ with mods enabled and Node.js 16.20.2+.</p>
            </div>
            <div class="qstep">
              <span class="qstep__num">2</span>
              <h3>Record with controls or tools</h3>
              <div class="qstep__cmd">
                <code>claude</code>
                <button type="button" class="copy-inline" data-copy="claude">Copy</button>
              </div>
              <p>Use the recording strip above the prompt, <code>/tracing start</code>, or agent tools <code>tracing_start</code> / <code>tracing_stop</code>.</p>
            </div>
            <div class="qstep">
              <span class="qstep__num">3</span>
              <h3>Investigate or open UI</h3>
              <p>Subagents join one trace automatically. Ask Claude to analyze the recording or open it at <a href="${UI_URL}/" target="_blank" rel="noopener">ui.agentprof.dev</a>.</p>
              <a href="${REPO_URL}/blob/main/packages/claude-tracing/README.md" class="qstep__link" target="_blank" rel="noopener">Claude Code plugin guide →</a>
            </div>
          </div>
        </div>

        <div class="quickstart-panel" data-panel="codex">
          <div class="quickstart-steps">
            <div class="qstep">
              <span class="qstep__num">1</span>
              <h3>Install Codex plugins</h3>
              <div class="qstep__cmd">
                <code>codex plugin marketplace add dreveman/agentprof
codex plugin add agentprof@agentprof
codex plugin add agentprof-skill@agentprof</code>
                <button type="button" class="copy-inline" data-copy="codex plugin marketplace add dreveman/agentprof&#10;codex plugin add agentprof@agentprof&#10;codex plugin add agentprof-skill@agentprof">Copy</button>
              </div>
              <p>Bundles native hooks and MCP tools over a private Unix socket—no fixed port or wrapper needed.</p>
            </div>
            <div class="qstep">
              <span class="qstep__num">2</span>
              <h3>Start recording</h3>
              <div class="qstep__cmd">
                <code>codex</code>
                <button type="button" class="copy-inline" data-copy="codex">Copy</button>
              </div>
              <p>Review hooks in <code>/hooks</code>, type <code>tracing start</code>, run your task, then <code>tracing stop</code> or exit.</p>
            </div>
            <div class="qstep">
              <span class="qstep__num">3</span>
              <h3>Investigate or open UI</h3>
              <p>Check <code>tracing status</code> for the trace path, analyze with the skill, or explore in <a href="${UI_URL}/" target="_blank" rel="noopener">ui.agentprof.dev</a>.</p>
              <a href="${REPO_URL}/blob/main/packages/codex-tracing/README.md" class="qstep__link" target="_blank" rel="noopener">Codex plugin guide →</a>
            </div>
          </div>
        </div>

        <div class="quickstart-panel" data-panel="muse">
          <div class="quickstart-steps">
            <div class="qstep">
              <span class="qstep__num">1</span>
              <h3>Install Muse Code plugins</h3>
              <div class="qstep__cmd">
                <code>muse plugins marketplace add agentprof dreveman/agentprof
muse plugins install agentprof@agentprof
muse plugins approve agentprof</code>
                <button type="button" class="copy-inline" data-copy="muse plugins marketplace add agentprof dreveman/agentprof&#10;muse plugins install agentprof@agentprof&#10;muse plugins approve agentprof">Copy</button>
              </div>
              <p>Requires Muse Code 1.4.1+ with plugins enabled and Node.js 16.20.2+.</p>
            </div>
            <div class="qstep">
              <span class="qstep__num">2</span>
              <h3>Record your session</h3>
              <div class="qstep__cmd">
                <code>muse</code>
                <button type="button" class="copy-inline" data-copy="muse">Copy</button>
              </div>
              <p>Type <code>tracing start</code>, run your task, then type <code>tracing stop</code> or exit Muse to save.</p>
            </div>
            <div class="qstep">
              <span class="qstep__num">3</span>
              <h3>Investigate or open UI</h3>
              <p>Native session logs supply response timing, token usage, tools, and subagents—open in <a href="${UI_URL}/" target="_blank" rel="noopener">ui.agentprof.dev</a>.</p>
              <a href="${REPO_URL}/blob/main/packages/muse-tracing/README.md" class="qstep__link" target="_blank" rel="noopener">Muse Code plugin guide →</a>
            </div>
          </div>
        </div>

        <div class="quickstart-panel" data-panel="antigravity">
          <div class="quickstart-steps">
            <div class="qstep">
              <span class="qstep__num">1</span>
              <h3>Install Antigravity plugins</h3>
              <div class="qstep__cmd">
                <code>agy plugin install https://github.com/dreveman/agentprof/tree/main/packages/agy-tracing
agy plugin install https://github.com/dreveman/agentprof/tree/ai-agents/plugins/agentprof-skill</code>
                <button type="button" class="copy-inline" data-copy="agy plugin install https://github.com/dreveman/agentprof/tree/main/packages/agy-tracing&#10;agy plugin install https://github.com/dreveman/agentprof/tree/ai-agents/plugins/agentprof-skill">Copy</button>
              </div>
              <p>Requires Google Antigravity with plugins enabled and Node.js 16.20.2+.</p>
            </div>
            <div class="qstep">
              <span class="qstep__num">2</span>
              <h3>Record your session</h3>
              <div class="qstep__cmd">
                <code>agy</code>
                <button type="button" class="copy-inline" data-copy="agy">Copy</button>
              </div>
              <p>Type <code>tracing start</code>, run your task, then <code>tracing stop</code>—or call the bundled MCP tools.</p>
            </div>
            <div class="qstep">
              <span class="qstep__num">3</span>
              <h3>Investigate or open UI</h3>
              <p>Subagents, compactions, context cache reuse, and companion Linux OS traces join one recording—open in <a href="${UI_URL}/" target="_blank" rel="noopener">ui.agentprof.dev</a>.</p>
              <a href="${REPO_URL}/blob/main/packages/agy-tracing/README.md" class="qstep__link" target="_blank" rel="noopener">Antigravity plugin guide →</a>
            </div>
          </div>
        </div>
      </div>
    </section>
  </div>

  <!-- FEATURED LIVE EXAMPLES -->
  <div class="section-wrapper section-wrapper--alt">
    <section class="examples-band">
      <div class="section-heading">
        <span class="section-kicker">Real-World Use Case &amp; Live Traces</span>
        <h2>See autonomous optimization and real traces in action</h2>
        <p>Start with our end-to-end cost-reduction case study, or open any bundled recording straight in <code>ui.agentprof.dev</code>.</p>
      </div>

      ${CASE_STUDIES.map((study) => renderCaseStudySpotlight(study)).join('\n')}

      <div class="example-grid">
        ${featured.map((ex) => renderExampleCard(ex)).join('\n')}
      </div>

      <div class="examples-band__more">
        <a href="/examples/" class="btn btn--secondary">View all ${BUNDLED_EXAMPLES.length} bundled examples →</a>
      </div>
    </section>
  </div>
</main>

${renderFooter({ brand })}
<script src="/assets/site.js" defer></script>
</body>
</html>`;
}

function renderExampleCard(ex, detailed = false) {
  const badges = [
    ...ex.harnesses.map((h) => harnessBadge(h)),
    ...(ex.accelerator ? [harnessBadge(ex.accelerator)] : []),
  ].join('');

  return `<article class="example-card${detailed ? ' example-card--detailed' : ''}">
  ${detailed ? `<a href="${escapeHtml(ex.uiUrl)}" class="example-card__media" target="_blank" rel="noopener">
    ${renderThemedImg(ex.screenshot, ex.screenshotAlt)}
  </a>` : ''}
  <div class="example-card__body">
    <div class="example-card__top">
      <span class="example-card__cat">${escapeHtml(ex.category)}</span>
      <span class="example-card__icons">${badges}</span>
    </div>
    <h3><a href="${escapeHtml(ex.uiUrl)}" target="_blank" rel="noopener">${escapeHtml(ex.title)}</a></h3>
    <p>${escapeHtml(ex.description)}</p>
    <div class="example-card__chips">
      ${ex.highlights.map((h) => `<span>${escapeHtml(h)}</span>`).join('')}
    </div>
    <div class="example-card__meta">${escapeHtml(ex.metadata)}</div>
    <div class="example-card__actions">
      <a href="${escapeHtml(ex.uiUrl)}" class="btn btn--sm btn--primary" target="_blank" rel="noopener">
        Open in UI
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M5 11 11 5M6 5h5v5"/></svg>
      </a>
      ${ex.caseStudyUrl ? `<a href="${escapeHtml(ex.caseStudyUrl)}" class="btn btn--sm btn--secondary">Case Study</a>` : ''}
      ${ex.reportUrl ? `<a href="${escapeHtml(ex.reportUrl)}" class="btn btn--sm btn--ghost" target="_blank" rel="noopener">Report ↗</a>` : `<a href="${REPO_URL}/blob/main/${escapeHtml(ex.sourcePath)}" class="btn btn--sm btn--ghost" target="_blank" rel="noopener">Notes</a>`}
    </div>
  </div>
</article>`;
}

// ---------------------------------------------------------------------------
// Examples Gallery Page (/examples/)
// ---------------------------------------------------------------------------
export function renderExamplesPage({ brand }) {
  return `${renderHead({
    title: 'Examples',
    description: 'Explore real recorded agentic traces in ui.agentprof.dev: end-to-end SGLang GPU inference, Pi vs Claude Code comparisons, multi-agent workflows, Codex, Muse Code, and Antigravity.',
    canonicalPath: '/examples/',
    brand,
  })}
<body class="page-examples">
${renderHeader({ section: 'examples', brand })}

<main class="site-content">
  <div class="section-wrapper section-wrapper--subhero">
    <section class="subhero">
      <span class="section-kicker">Bundled Recordings</span>
      <h1>Explore real agentic traces</h1>
      <p>Every trace below is checked into the repository, verified in CI, and opens directly in <a href="${UI_URL}/" target="_blank" rel="noopener">ui.agentprof.dev</a> inside your browser&rsquo;s WebAssembly Trace Processor.</p>
    </section>
  </div>

  <div class="section-wrapper">
    <section class="examples-gallery">
      <div class="examples-section-head">
        <span class="section-kicker">Real-World Case Study</span>
        <h2>Autonomous harness &amp; cost optimization</h2>
      </div>
      ${CASE_STUDIES.map((study) => renderCaseStudySpotlight(study)).join('\n')}

      <div class="examples-section-head examples-section-head--spaced">
        <span class="section-kicker">Interactive Recordings</span>
        <h2>All ${BUNDLED_EXAMPLES.length} bundled traces</h2>
      </div>
      <div class="example-grid example-grid--gallery">
        ${BUNDLED_EXAMPLES.map((ex) => renderExampleCard(ex, true)).join('\n')}
      </div>
    </section>
  </div>
</main>

${renderFooter({ brand })}
<script src="/assets/site.js" defer></script>
</body>
</html>`;
}

function renderCaseStudySpotlight(study) {
  const badges = study.harnesses.map((h) => harnessBadge(h)).join('');
  return `<article class="case-spotlight">
  <div class="case-spotlight__content">
    <div class="case-spotlight__top">
      <span class="case-spotlight__kicker">${escapeHtml(study.category)}</span>
      <span class="case-spotlight__icons">${badges}</span>
    </div>
    <h3><a href="${escapeHtml(study.url)}">${escapeHtml(study.title)}</a></h3>
    <p>${escapeHtml(study.subtitle)}</p>
    <div class="case-spotlight__metrics">
      ${study.kpis
        .map(
          (k) => `<div class="case-spotlight__metric">
        <span class="case-spotlight__metric-label">${escapeHtml(k.label)}</span>
        <strong>${escapeHtml(k.value)}</strong>
        <span class="case-spotlight__metric-delta">${escapeHtml(k.delta)}</span>
      </div>`,
        )
        .join('')}
    </div>
    <div class="case-spotlight__actions">
      <a href="${escapeHtml(study.url)}" class="btn btn--primary">Read Case Study →</a>
      <a href="${escapeHtml(study.reportUrl)}" class="btn btn--secondary" target="_blank" rel="noopener">Open Evidence Report ↗</a>
      <a href="${escapeHtml(study.uiUrl)}" class="btn btn--ghost" target="_blank" rel="noopener">Compare in Profiler UI ↗</a>
    </div>
  </div>
  <a href="${escapeHtml(study.url)}" class="case-spotlight__media">
    ${renderThemedImg(study.screenshot, study.screenshotAlt)}
  </a>
</article>`;
}

// ---------------------------------------------------------------------------
// Case Study Detail Page (/examples/<slug>/)
// ---------------------------------------------------------------------------
export function renderCaseStudyPage({ brand, study }) {
  const badges = study.harnesses.map((h) => harnessBadge(h)).join('');
  const maxCost = Math.max(...study.iterations.map((it) => it.cost));
  const statusLabel = {
    baseline: 'Baseline',
    kept: 'Kept',
    rejected: 'Reverted',
    winner: 'Winner',
    confirmed: 'Repeat OK',
  };

  return `${renderHead({
    title: study.title,
    description: study.subtitle,
    canonicalPath: study.url,
    brand,
  })}
<body class="page-examples page-case-study">
${renderHeader({ section: 'examples', brand })}

<main class="site-content">
  <div class="section-wrapper section-wrapper--subhero">
    <section class="subhero subhero--case">
      <nav class="case-breadcrumb" aria-label="Breadcrumb">
        <a href="/">Home</a>
        <span aria-hidden="true">/</span>
        <a href="/examples/">Examples</a>
        <span aria-hidden="true">/</span>
        <span>Case Study</span>
      </nav>
      <div class="case-hero__meta">
        <span class="section-kicker">${escapeHtml(study.category)}</span>
        <span class="case-hero__badges">${badges}</span>
      </div>
      <h1>${escapeHtml(study.title)}</h1>
      <p class="case-hero__subtitle">${escapeHtml(study.subtitle)}</p>
      <p class="case-hero__spec">${escapeHtml(study.metadata)}</p>
      <div class="case-hero__actions">
        <a href="${escapeHtml(study.reportUrl)}" class="btn btn--primary" target="_blank" rel="noopener">
          Open Autonomous Evidence Report
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M5 11 11 5M6 5h5v5"/></svg>
        </a>
        <a href="${escapeHtml(study.uiUrl)}" class="btn btn--secondary" target="_blank" rel="noopener">
          Compare Traces in Profiler UI ↗
        </a>
        <a href="${REPO_URL}/blob/main/${escapeHtml(study.extensionPath)}" class="btn btn--ghost" target="_blank" rel="noopener">
          View Extension on GitHub ↗
        </a>
      </div>
    </section>
  </div>

  <div class="section-wrapper">
    <article class="case-page">
      <!-- KPI STRIP -->
      <section class="case-kpis" aria-label="Headline results">
        ${study.kpis
          .map(
            (k) => `<div class="case-kpi">
          <span class="case-kpi__label">${escapeHtml(k.label)}</span>
          <div class="case-kpi__value">${escapeHtml(k.value)}</div>
          <div class="case-kpi__delta">${escapeHtml(k.delta)}</div>
          <p class="case-kpi__note">${escapeHtml(k.note)}</p>
        </div>`,
          )
          .join('')}
      </section>

      <!-- 1. SETUP -->
      <section class="case-section" id="setup">
        <h2>1. The setup: autonomous harness optimization in a loop</h2>
        <p>
          We pointed an autonomous optimizer agent (<strong>Pi + Anthropic Opus 5.6, medium effort</strong>, equipped with the <a href="/docs/ai-skills"><code>agentprof</code> AI analysis skill</a>) at a fixed real-world code-review workload: <strong>vanilla Pi running OpenAI GPT-6-Sol (medium effort)</strong> to review Agent Profiler commit <code>46e3d5a</code>.
        </p>
        <div class="case-split">
          <div class="case-card">
            <h3>Fixed target review prompt</h3>
            <blockquote>
              &ldquo;Review commit 46e3d5a (origin/main..46e3d5a) in this repository as a senior maintainer. Check correctness, edge cases, security/privacy, performance, packaging/CI integration, and test coverage. Report concrete findings grouped by severity (High / Medium / Low) with exact file paths, line references, why each issue matters, and a concise fix. End with an overall verdict (Approve / Request changes).&rdquo;
            </blockquote>
          </div>
          <div class="case-card">
            <h3>Optimizer rules &amp; guardrails</h3>
            <ul>
              <li><strong>Fixed model &amp; prompt:</strong> Keep <code>openai/gpt-6-sol</code> (medium) and the review prompt unchanged—only iterate on Pi configuration, system prompt, and custom extensions.</li>
              <li><strong>Budget:</strong> 1 baseline run + up to 8 optimization iterations + 1 fresh repeat check.</li>
              <li><strong>Quality bar:</strong> Every cited path and line range must exist at <code>46e3d5a</code>, and the winner must preserve all <strong>5/5</strong> baseline findings without false positives.</li>
              <li><strong>Verifiable output:</strong> Every decision backed by PerfettoSQL queries on recorded <code>.pftrace</code> files, compiled into an offline <a href="${escapeHtml(study.reportUrl)}" target="_blank" rel="noopener">Evidence Report</a>.</li>
            </ul>
          </div>
        </div>
      </section>

      <!-- 2. BASELINE DIAGNOSIS -->
      <section class="case-section" id="baseline">
        <h2>2. What Agent Profiler revealed in the baseline trace</h2>
        <p>
          Vanilla Pi completed the review in <strong>21.6 s</strong> across <strong>12 model responses</strong> and <strong>13 tool calls</strong> (file reads and <code>git</code> shell commands), costing <strong>$0.1553</strong>. Querying <code>dev_agentprof_root_sessions</code> immediately exposed where the money went:
        </p>
        <div class="case-split case-split--narrow">
          <div class="case-card">
            <h3>Baseline cost breakdown ($0.1553)</h3>
            <ul class="case-breakdown">
              <li><span>Prompt cache writes (32k tool-result tokens)</span><strong>$0.0952 (61%)</strong></li>
              <li><span>Prompt cache reads (211k re-read tokens)</span><strong>$0.0422 (27%)</strong></li>
              <li><span>Output tokens (1,777 tokens)</span><strong>$0.0178 (11%)</strong></li>
              <li><span>Uncached input tokens</span><strong>$0.0001 (&lt;1%)</strong></li>
            </ul>
            <p class="case-card__foot">
              Cache reuse was already healthy at <strong>84.7%</strong>—the problem wasn&rsquo;t cache misses, it was paying the 25% cache-write premium to store exploratory tool results and re-reading a growing prefix 12 times.
            </p>
          </div>
          <figure class="case-figure">
            <a href="${escapeHtml(study.uiUrl)}" target="_blank" rel="noopener">
              ${renderThemedImg(study.screenshot, study.screenshotAlt)}
            </a>
            <figcaption>
              Side-by-side comparison in <code>ui.agentprof.dev</code> (<code>00-vanilla</code> pinned as baseline vs. winning <code>08-lossless-full-coverage</code>): total cost −75%, wall time −35%, prompt tokens −88%.
              <a href="${escapeHtml(study.uiUrl)}" target="_blank" rel="noopener">Open interactive comparison ↗</a>
            </figcaption>
          </figure>
        </div>
      </section>

      <!-- 3. ITERATION TRAJECTORY -->
      <section class="case-section" id="iterations">
        <h2>3. All 10 recorded runs—including failed hypotheses and reverts</h2>
        <p>
          Rather than guessing, the optimizer measured every hypothesis in a fresh Pi trace and reverted changes that inflated cost or dropped review quality.
        </p>

        <div class="case-bars" role="img" aria-label="Cost per iteration from $0.1553 baseline to $0.0383 winner">
          ${study.iterations
            .map((it) => {
              const pct = Math.max(4, Math.round((it.cost / maxCost) * 100));
              const sign = it.deltaPct > 0 ? '+' : '';
              return `<div class="case-bar-row case-bar-row--${it.status}">
            <div class="case-bar-row__name">
              <code>${escapeHtml(it.run)}</code>
              <span class="case-pill case-pill--${it.status}">${statusLabel[it.status]}</span>
            </div>
            <div class="case-bar-row__track">
              <span class="case-bar-row__fill" style="width:${pct}%"></span>
            </div>
            <div class="case-bar-row__val">
              <strong>$${it.cost.toFixed(4)}</strong>
              <span>${it.run === '00-vanilla' ? 'baseline' : `${sign}${it.deltaPct.toFixed(1)}%`}</span>
            </div>
          </div>`;
            })
            .join('')}
        </div>

        <div class="case-table-wrap">
          <table class="case-table">
            <thead>
              <tr>
                <th>Run</th>
                <th>Change</th>
                <th class="num">Resp / Tools</th>
                <th class="num">Prompt tok</th>
                <th class="num">Cost</th>
                <th class="num">vs. Vanilla</th>
                <th>Findings</th>
                <th>Decision</th>
              </tr>
            </thead>
            <tbody>
              ${study.iterations
                .map((it) => {
                  const sign = it.deltaPct > 0 ? '+' : '';
                  return `<tr class="case-row--${it.status}">
                <td><code>${escapeHtml(it.run)}</code></td>
                <td>${escapeHtml(it.label)}</td>
                <td class="num">${it.responses} / ${it.tools}</td>
                <td class="num">${it.promptTokens.toLocaleString('en-US')}</td>
                <td class="num"><strong>$${it.cost.toFixed(4)}</strong></td>
                <td class="num">${it.run === '00-vanilla' ? '—' : `${sign}${it.deltaPct.toFixed(1)}%`}</td>
                <td>${escapeHtml(it.findings)}</td>
                <td><span class="case-pill case-pill--${it.status}">${statusLabel[it.status]}</span> ${escapeHtml(it.decision)}</td>
              </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>

        <div class="case-split">
          <div class="case-card case-card--good">
            <h3>What drove the −75.3% savings</h3>
            <ul>
              <li><strong>Pre-built change package in code (<code>02 → 03</code>):</strong> A Pi extension parses the git range in the prompt and injects new source files, diffs, and test case names directly—skipping lockfiles, bundles, licenses, and images.</li>
              <li><strong>One response, zero tools, no cache writes (<code>03</code>):</strong> Turning off tools and setting <code>prompt_cache_options.mode = "explicit"</code> eliminated both multi-turn re-reads and the 25% cache-write surcharge (<strong>−44.2%</strong> before any tier change).</li>
              <li><strong>OpenAI flex service tier (<code>04</code>):</strong> Halved token pricing (<code>$0.0866 → $0.0429</code>); standard-tier equivalent of the final winner is <strong>$0.0766 (−50.7%)</strong>.</li>
              <li><strong>Lossless input trimming (<code>05 → 08</code>):</strong> Compacting imports, diff context, and line numbers removed another <strong>13%</strong> of input tokens (<code>34,444 → 29,888</code>).</li>
            </ul>
          </div>
          <div class="case-card case-card--warn">
            <h3>What failed—and why traces + guardrails mattered</h3>
            <ul>
              <li><strong>Asking the model to batch reads (<code>01</code>) backfired (+61.6%):</strong> Calling <code>cat -n</code> on whole files ballooned peak context from 38k to 84k tokens (<code>$0.2509</code>) and missed vanilla&rsquo;s High defect.</li>
              <li><strong>A trimming bug caused a false High (<code>06</code>):</strong> An overly broad SPDX filter stripped a real code line that contained a license string. The optimizer caught it, tightened the regex, and verified <strong>0 lost lines across 403 repo files (96,373 lines)</strong>.</li>
              <li><strong>Over-terse output prompts dropped recall (<code>07</code>):</strong> Cheapest run (<code>$0.0380</code>), but missed a Medium finding and was reverted in favor of full checklist coverage (<code>08</code>, <code>$0.0383</code>).</li>
            </ul>
          </div>
        </div>
      </section>

      <!-- 4. WINNING SETUP -->
      <section class="case-section" id="winning-setup">
        <h2>4. The winning Pi extension &amp; configuration</h2>
        <p>
          Everything the optimizer built is checked into <a href="${REPO_URL}/tree/main/${escapeHtml(study.repoDir)}" target="_blank" rel="noopener"><code>${escapeHtml(study.repoDir)}/</code></a>. The winning run invokes Pi with the custom <a href="${REPO_URL}/blob/main/${escapeHtml(study.extensionPath)}" target="_blank" rel="noopener"><code>review-pack.ts</code></a> extension and <a href="${REPO_URL}/blob/main/${escapeHtml(study.systemPromptPath)}" target="_blank" rel="noopener"><code>winner-system-prompt.md</code></a>:
        </p>
        <div class="case-code-block">
          <pre><code>pi --model openai/gpt-6-sol --thinking medium \\
  --no-tools --no-skills --no-context-files \\
  -e examples/pi-review-cost/extensions/review-pack.ts \\
  --review-pack --review-one-shot --review-flex \\
  --system-prompt "$(cat examples/pi-review-cost/winner-system-prompt.md)" \\
  -p "$(cat examples/pi-review-cost/prompt.txt)"</code></pre>
        </div>
        <div class="case-flags">
          <div><code>--review-pack</code><span>Parses the git commit/range in the prompt on <code>before_agent_start</code> and injects a compact, lossless package of new sources, diffs, and test names.</span></div>
          <div><code>--review-one-shot</code><span>Clears active tools and sets <code>prompt_cache_options = { mode: "explicit" }</code> in <code>before_provider_request</code> so a single request never pays cache-write overhead.</span></div>
          <div><code>--review-flex</code><span>Requests <code>service_tier = "flex"</code> (half-price best-effort tier). Drop this flag for standard-tier SLA while keeping the <strong>−50.7%</strong> harness savings.</span></div>
        </div>
      </section>

      <!-- 5. QUALITY & LIMITS -->
      <section class="case-section" id="quality">
        <h2>5. Finding parity &amp; honest trade-offs</h2>
        <p>
          Every cited path and line range across all 10 runs was verified against commit <code>46e3d5a</code>. Both the winning run (<code>08</code>) and its fresh repeat reported all five baseline findings plus two genuine defects vanilla missed (which we subsequently fixed before merging the Antigravity PR).
        </p>
        <div class="case-table-wrap">
          <table class="case-table">
            <thead>
              <tr>
                <th>Defect at commit 46e3d5a</th>
                <th>Vanilla (00)</th>
                <th>Winner (08)</th>
                <th>Repeat</th>
              </tr>
            </thead>
            <tbody>
              ${study.findingsTable
                .map(
                  (row) => `<tr>
                <td>${escapeHtml(row.finding)}</td>
                <td>${escapeHtml(row.baseline)}</td>
                <td><strong>${escapeHtml(row.winner)}</strong></td>
                <td>${escapeHtml(row.repeat)}</td>
              </tr>`,
                )
                .join('')}
            </tbody>
          </table>
        </div>

        <div class="case-callout">
          <h3>Limits to keep in mind before making this your default</h3>
          <ul>
            <li><strong>Small sample size:</strong> Measured on one real commit with one baseline and two winner runs. Validate across a representative set of PRs in your own repo before switching defaults.</li>
            <li><strong>No tools in one-shot mode:</strong> The winner cannot execute tests or open unchanged files outside the diff. For cross-file architectural reviews, keep tools enabled (dropping <code>--no-tools</code> and <code>--review-one-shot</code>).</li>
            <li><strong>Flex tier trade-off:</strong> About a third of the total reduction comes from OpenAI&rsquo;s flex tier (which can be slower or capacity-limited under load). At standard tier, the exact same extension still saves <strong>50.7%</strong> (<code>$0.1553 → $0.0766</code>).</li>
            <li><strong>Checklist provenance:</strong> The general six-angle review checklist was written after reading vanilla&rsquo;s review, which may favor recall on this specific commit.</li>
          </ul>
        </div>
      </section>

      <!-- 6. LIVE EVIDENCE REPORT CTA -->
      <section class="case-cta-band">
        <div>
          <span class="section-kicker">Inspect the Source Evidence</span>
          <h2>Explore the autonomous Evidence Report &amp; raw traces</h2>
          <p>
            Read the exact offline HTML Evidence Report compiled by the optimizer—hover any number to see its PerfettoSQL query—or launch both recordings side by side in <code>ui.agentprof.dev</code>.
          </p>
        </div>
        <div class="case-cta-band__actions">
          <a href="${escapeHtml(study.reportUrl)}" class="btn btn--primary" target="_blank" rel="noopener">Open Autonomous Evidence Report ↗</a>
          <a href="${escapeHtml(study.uiUrl)}" class="btn btn--secondary" target="_blank" rel="noopener">Compare in ui.agentprof.dev ↗</a>
        </div>
      </section>
    </article>
  </div>
</main>

${renderFooter({ brand })}
<script src="/assets/site.js" defer></script>
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// Docs Page Shell (/docs/...)
// ---------------------------------------------------------------------------
export function renderDocsPage({ brand, title, description, canonicalPath, currentSlug, html, headings, prevPage, nextPage, sourceFile }) {
  const navHtml = DOC_SECTIONS.map((sec) => {
    const links = sec.items
      .map((item) => {
        const href = item.slug ? `/docs/${item.slug}` : '/docs/';
        const isActive = item.slug === currentSlug;
        return `<li><a href="${href}"${isActive ? ' class="is-active" aria-current="page"' : ''}>${escapeHtml(item.title)}</a></li>`;
      })
      .join('');
    return `<div class="docs-nav__group">
      <div class="docs-nav__title">${escapeHtml(sec.title)}</div>
      <ul>${links}</ul>
    </div>`;
  }).join('\n');

  const tocHtml = headings.length > 0
    ? `<div class="docs-toc__title">On this page</div>
       <ul>${headings
         .map(
           (h) =>
             `<li class="toc-l${h.level}"><a href="#${escapeHtml(h.id)}">${escapeHtml(h.text)}</a></li>`,
         )
         .join('')}</ul>`
    : '';

  const pagerHtml = prevPage || nextPage
    ? `<nav class="docs-pager" aria-label="Pagination">
        ${prevPage ? `<a class="docs-pager__link docs-pager__link--prev" href="${prevPage.href}"><span>← Previous</span><strong>${escapeHtml(prevPage.title)}</strong></a>` : '<span></span>'}
        ${nextPage ? `<a class="docs-pager__link docs-pager__link--next" href="${nextPage.href}"><span>Next →</span><strong>${escapeHtml(nextPage.title)}</strong></a>` : '<span></span>'}
      </nav>`
    : '';

  const editLink = sourceFile
    ? `<div class="docs-source-link"><a href="${REPO_URL}/blob/main/${escapeHtml(sourceFile)}" target="_blank" rel="noopener">View source on GitHub (${escapeHtml(sourceFile)})</a></div>`
    : '';

  return `${renderHead({ title, description, canonicalPath, brand })}
<body class="page-docs">
${renderHeader({ section: 'docs', brand })}

<div class="docs-shell">
  <aside class="docs-nav" id="docs-nav" aria-label="Documentation navigation">
    <div class="docs-nav__mobile-head">
      <span>Documentation</span>
      <button type="button" class="docs-nav__close" id="docs-nav-close" aria-label="Close navigation">&times;</button>
    </div>
    ${navHtml}
  </aside>
  <div class="docs-backdrop" id="docs-backdrop"></div>

  <main class="docs-main">
    <article class="md-content">
      ${html}
      ${editLink}
      ${pagerHtml}
    </article>
    ${renderFooter({ brand, compact: true })}
  </main>

  <aside class="docs-toc" aria-label="Table of contents">
    ${tocHtml}
  </aside>
</div>

<script src="/assets/site.js" defer></script>
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// 404 Page (404.html, served automatically by Cloudflare Pages)
// ---------------------------------------------------------------------------
export function renderNotFoundPage({ brand }) {
  return `${renderHead({
    title: 'Page not found',
    description: 'The requested page could not be found on agentprof.dev.',
    canonicalPath: '/404',
    brand,
  })}
<body class="page-not-found">
${renderHeader({ section: 'home', brand })}

<main class="site-content">
  <div class="section-wrapper section-wrapper--hero">
    <section class="hero">
      <div class="hero__eyebrow">
        <span class="hero__dot"></span>
        <span>404 &middot; Page not found</span>
      </div>
      <h1>This page isn&rsquo;t in the <span>trace</span></h1>
      <p class="hero__subtitle">
        The link you followed may be outdated or moved. Jump back to the overview, browse the docs, or open the profiler UI directly.
      </p>
      <div class="hero__actions">
        <a href="/" class="btn btn--primary">Back to Home</a>
        <a href="/docs/" class="btn btn--secondary">Browse Docs</a>
        <a href="${UI_URL}/" class="btn btn--ghost" target="_blank" rel="noopener">Open ui.agentprof.dev ↗</a>
      </div>
    </section>
  </div>
</main>

${renderFooter({ brand })}
<script src="/assets/site.js" defer></script>
</body>
</html>`;
}
