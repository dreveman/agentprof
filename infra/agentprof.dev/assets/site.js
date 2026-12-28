// SPDX-License-Identifier: Apache-2.0
// Interactive behaviors for agentprof.dev: theme toggle, tabs, copy buttons,
// hero stack inspector, docs scroll-spy TOC, mobile drawers, and BM25 docs search.

'use strict';

(function () {
  // 1. Light / Dark theme toggle
  function setupThemeToggle() {
    const btn = document.getElementById('theme-toggle');
    if (!btn) return;
    btn.addEventListener('click', () => {
      const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try {
        localStorage.setItem('ap-theme', next);
      } catch (_) {
        // Ignore storage restrictions
      }
    });
  }

  // 2. Mobile header menu & docs sidebar drawer
  function setupMobileMenus() {
    const header = document.querySelector('.site-header');
    const menuBtn = document.getElementById('mobile-menu-btn');
    const docsNav = document.getElementById('docs-nav');
    const docsClose = document.getElementById('docs-nav-close');
    const backdrop = document.getElementById('docs-backdrop');

    if (!menuBtn || !header) return;

    const closeDrawer = () => {
      if (docsNav) docsNav.classList.remove('is-open');
      if (backdrop) backdrop.classList.remove('is-open');
      menuBtn.setAttribute('aria-expanded', 'false');
    };

    menuBtn.addEventListener('click', () => {
      if (docsNav) {
        const opening = !docsNav.classList.contains('is-open');
        docsNav.classList.toggle('is-open', opening);
        if (backdrop) backdrop.classList.toggle('is-open', opening);
        menuBtn.setAttribute('aria-expanded', String(opening));
      } else {
        const opening = !header.classList.contains('is-menu-open');
        header.classList.toggle('is-menu-open', opening);
        menuBtn.setAttribute('aria-expanded', String(opening));
      }
    });

    if (docsClose) docsClose.addEventListener('click', closeDrawer);
    if (backdrop) backdrop.addEventListener('click', closeDrawer);
  }

  // 3. Interactive Hero Stack Layer Inspector
  const LAYER_DETAILS = {
    harness: {
      mod: 'dev.agentprof.turns',
      text: 'Follow each prompt through streamed responses, TTFT, scripted tools, context, and parallel subagents.',
    },
    os: {
      mod: 'dev.agentprof.system',
      text: 'Correlates companion Linux system traces: harness and child CPU, runnable delay, D-state I/O, and RSS.',
    },
    inference: {
      mod: 'dev.agentprof.inference',
      text: 'Links model requests by Request ID to SGLang prefill and decode batches, scheduler calls, and CUDA graphs.',
    },
    gpu: {
      mod: 'org.pytorch.kernels',
      text: 'Breaks down GPU kernel time by stage (Dense FFN, Attention, LM head), operators, launches, and power.',
    },
  };

  function setupHeroDiagram() {
    const diagram = document.querySelector('[data-hero-diagram]');
    const inspector = document.getElementById('hero-inspector');
    if (!diagram || !inspector) return;

    const layers = diagram.querySelectorAll('[data-layer]');
    const modEl = inspector.querySelector('.hero-inspector__mod');
    const textEl = inspector.querySelector('.hero-inspector__text');

    const activate = (key) => {
      const info = LAYER_DETAILS[key];
      if (!info) return;
      layers.forEach((el) => {
        const on = el.getAttribute('data-layer') === key;
        el.classList.toggle('is-active', on);
        el.setAttribute('aria-selected', String(on));
      });
      if (modEl) modEl.textContent = info.mod;
      if (textEl) textEl.textContent = info.text;
    };

    layers.forEach((btn) => {
      btn.addEventListener('click', () => activate(btn.getAttribute('data-layer')));
      btn.addEventListener('mouseenter', () => activate(btn.getAttribute('data-layer')));
    });
  }

  // 4. Generic tabbed switchers (skill install, evidence widgets, capture screenshots, quickstart)
  function setupTabs() {
    document.querySelectorAll('[data-tab-group]').forEach((group) => {
      const tabs = group.querySelectorAll('[data-tab]');
      const panels = group.querySelectorAll('[data-panel]');
      tabs.forEach((tab) => {
        tab.addEventListener('click', () => {
          const target = tab.getAttribute('data-tab');
          tabs.forEach((t) => {
            const on = t === tab;
            t.classList.toggle('is-active', on);
            t.setAttribute('aria-selected', String(on));
          });
          panels.forEach((p) => {
            p.classList.toggle('is-active', p.getAttribute('data-panel') === target);
          });
        });
      });
    });
  }

  // 5. Copy-to-clipboard buttons (both landing quickstart & docs code blocks)
  function setupCopyButtons() {
    document.querySelectorAll('.copy-inline').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const text = btn.getAttribute('data-copy') || '';
        try {
          await navigator.clipboard.writeText(text);
          const orig = btn.textContent;
          btn.textContent = 'Copied';
          btn.classList.add('is-copied');
          setTimeout(() => {
            btn.textContent = orig;
            btn.classList.remove('is-copied');
          }, 1400);
        } catch (_) {
          // Clipboard API unavailable
        }
      });
    });

    document.querySelectorAll('.code-copy-button').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const wrapper = btn.closest('.code-block-wrapper');
        const code = wrapper?.querySelector('code');
        if (!code) return;
        try {
          await navigator.clipboard.writeText(code.textContent || '');
          const orig = btn.textContent;
          btn.textContent = 'Copied';
          btn.classList.add('copied');
          setTimeout(() => {
            btn.textContent = orig;
            btn.classList.remove('copied');
          }, 1400);
        } catch (_) {
          // Clipboard API unavailable
        }
      });
    });
  }

  // 6. Docs right-hand TOC scroll-spy
  function setupTocScrollSpy() {
    const tocLinks = Array.from(document.querySelectorAll('.docs-toc a'));
    if (tocLinks.length === 0) return;

    const pairs = tocLinks
      .map((link) => {
        const id = link.getAttribute('href')?.slice(1);
        const heading = id ? document.getElementById(id) : null;
        return heading ? { link, heading } : null;
      })
      .filter(Boolean);

    if (pairs.length === 0) return;

    const update = () => {
      const scrollY = window.scrollY + 110;
      let current = pairs[0];
      for (const p of pairs) {
        if (p.heading.offsetTop <= scrollY) current = p;
      }
      for (const p of pairs) {
        p.link.classList.toggle('is-active', p === current);
      }
    };

    window.addEventListener('scroll', update, { passive: true });
    update();
  }

  // 7. Client-side Docs Search (loaded lazily from /assets/search_index.json)
  function setupDocsSearch() {
    const box = document.getElementById('search-box');
    const resultsEl = document.getElementById('search-res');
    const container = document.getElementById('search');
    if (!box || !resultsEl || !container) return;

    let docs = null;
    let loading = null;
    let items = [];
    let selected = -1;

    const loadIndex = () => {
      if (docs) return Promise.resolve(docs);
      if (!loading) {
        loading = fetch('/assets/search_index.json')
          .then((r) => (r.ok ? r.json() : []))
          .then((data) => {
            docs = data;
            return data;
          })
          .catch(() => {
            loading = null;
            return [];
          });
      }
      return loading;
    };

    const tokenize = (q) =>
      (q.toLowerCase().match(/[a-z0-9_.-]{2,}/g) || []);

    const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    const highlight = (el, text, terms) => {
      if (!terms.length) {
        el.textContent = text;
        return;
      }
      const re = new RegExp(`(${terms.map(escapeRegex).join('|')})`, 'ig');
      let last = 0;
      let m;
      while ((m = re.exec(text)) !== null) {
        if (m.index > last) el.appendChild(document.createTextNode(text.slice(last, m.index)));
        const mark = document.createElement('mark');
        mark.textContent = m[0];
        el.appendChild(mark);
        last = m.index + m[0].length;
      }
      if (last < text.length) el.appendChild(document.createTextNode(text.slice(last)));
    };

    const snippet = (doc, terms) => {
      const body = doc.body || '';
      const lower = body.toLowerCase();
      let pos = -1;
      for (const t of terms) {
        const idx = lower.indexOf(t);
        if (idx !== -1 && (pos === -1 || idx < pos)) pos = idx;
      }
      if (pos === -1) pos = 0;
      const start = Math.max(0, pos - 36);
      let out = body.slice(start, start + 150);
      if (start > 0) out = '…' + out;
      if (start + 150 < body.length) out += '…';
      return out;
    };

    const updateSelection = () => {
      const nodes = resultsEl.querySelectorAll('.sr-item');
      nodes.forEach((n, idx) => n.classList.toggle('is-selected', idx === selected));
    };

    const run = async () => {
      const q = box.value.trim();
      if (!q) {
        resultsEl.innerHTML = '';
        resultsEl.classList.remove('is-open');
        items = [];
        return;
      }
      const terms = tokenize(q);
      if (!terms.length) return;

      const index = await loadIndex();
      if (box.value.trim() !== q) return;

      const scored = [];
      for (const doc of index) {
        const titleL = (doc.title || '').toLowerCase();
        const bodyL = (doc.body || '').toLowerCase();
        const headings = doc.headings || [];
        let score = 0;
        let matchedHeadingId = '';

        for (const t of terms) {
          if (titleL.includes(t)) score += titleL === q.toLowerCase() ? 30 : 12;
          for (const h of headings) {
            if (h.text.toLowerCase().includes(t)) {
              score += 6;
              if (!matchedHeadingId && h.id) matchedHeadingId = h.id;
            }
          }
          if (bodyL.includes(t)) score += 2;
        }
        if (score > 0) {
          scored.push({ doc, score, anchor: matchedHeadingId });
        }
      }

      scored.sort((a, b) => b.score - a.score);
      items = scored.slice(0, 8);
      selected = -1;
      resultsEl.innerHTML = '';

      if (items.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'sr-empty';
        empty.textContent = `No matches for "${q}"`;
        resultsEl.appendChild(empty);
      } else {
        for (const { doc, anchor } of items) {
          const a = document.createElement('a');
          a.className = 'sr-item';
          a.href = doc.url + (anchor ? `#${anchor}` : '');

          const head = document.createElement('div');
          head.className = 'sr-item__head';

          const titleEl = document.createElement('span');
          titleEl.className = 'sr-item__title';
          highlight(titleEl, doc.title, terms);

          const secEl = document.createElement('span');
          secEl.className = 'sr-item__section';
          secEl.textContent = doc.section || '';

          head.appendChild(titleEl);
          head.appendChild(secEl);

          const snip = document.createElement('div');
          snip.className = 'sr-item__snippet';
          highlight(snip, snippet(doc, terms), terms);

          a.appendChild(head);
          a.appendChild(snip);
          resultsEl.appendChild(a);
        }
      }
      resultsEl.classList.add('is-open');
    };

    let timer = null;
    box.addEventListener('focus', () => {
      loadIndex();
      if (box.value.trim()) resultsEl.classList.add('is-open');
    });
    box.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(run, 80);
    });
    box.addEventListener('keydown', (e) => {
      if (!items.length) return;
      if (e.key === 'ArrowDown') {
        selected = Math.min(items.length - 1, selected + 1);
        updateSelection();
        e.preventDefault();
      } else if (e.key === 'ArrowUp') {
        selected = Math.max(0, selected - 1);
        updateSelection();
        e.preventDefault();
      } else if (e.key === 'Enter') {
        const target = resultsEl.querySelectorAll('.sr-item')[selected >= 0 ? selected : 0];
        if (target) window.location.href = target.getAttribute('href');
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === '/' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
        e.preventDefault();
        box.focus();
        box.select();
      } else if (e.key === 'Escape') {
        resultsEl.classList.remove('is-open');
        box.blur();
      }
    });

    document.addEventListener('click', (e) => {
      if (!container.contains(e.target)) {
        resultsEl.classList.remove('is-open');
      }
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    setupThemeToggle();
    setupMobileMenus();
    setupHeroDiagram();
    setupTabs();
    setupCopyButtons();
    setupTocScrollSpy();
    setupDocsSearch();
  });
})();
