// SPDX-License-Identifier: Apache-2.0
// Zero-dependency Markdown renderer and syntax highlighter for agentprof.dev.

export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function slugify(text) {
  return String(text)
    .toLowerCase()
    .replace(/<[^>]+>/g, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/&[a-z]+;/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'section';
}

// Lightweight, deterministic syntax highlighter for SQL, shell, HTML, JSON, JS/TS.
export function highlightCode(code, lang) {
  const normalized = (lang || '').trim().toLowerCase();
  const escaped = escapeHtml(code);
  if (!normalized || normalized === 'text' || normalized === 'plain') {
    return escaped;
  }

  // Tokenize via single-pass regex so replacement spans never collide.
  const highlightWith = (regex, classify) =>
    escaped.replace(regex, (match, ...args) => {
      const cls = classify(match, args);
      return cls ? `<span class="tok-${cls}">${match}</span>` : match;
    });

  if (normalized === 'sql' || normalized === 'perfettosql') {
    const keywords = new Set([
      'INCLUDE', 'PERFETTO', 'MODULE', 'SELECT', 'FROM', 'WHERE', 'JOIN',
      'LEFT', 'RIGHT', 'INNER', 'OUTER', 'CROSS', 'ON', 'USING', 'AS', 'AND',
      'OR', 'NOT', 'IN', 'IS', 'NULL', 'ORDER', 'BY', 'GROUP', 'HAVING',
      'LIMIT', 'OFFSET', 'DESC', 'ASC', 'DISTINCT', 'UNION', 'ALL', 'CASE',
      'WHEN', 'THEN', 'ELSE', 'END', 'CAST', 'OVER', 'PARTITION', 'WITH',
      'RECURSIVE', 'CREATE', 'TABLE', 'VIEW', 'FUNCTION', 'RETURNS', 'LIKE',
      'GLOB', 'BETWEEN', 'EXISTS', 'TRUE', 'FALSE', 'INT', 'LONG', 'DOUBLE',
      'STRING', 'BOOL',
    ]);
    return highlightWith(
      /(--[^\n]*|'[^']*'|\b[A-Za-z_][A-Za-z0-9_]*\b|\b\d+(?:\.\d+)?(?:e[+-]?\d+)?\b)/gi,
      (m) => {
        if (m.startsWith('--')) return 'comment';
        if (m.startsWith("'")) return 'string';
        if (/^\d/.test(m)) return 'number';
        if (keywords.has(m.toUpperCase())) return 'keyword';
        return null;
      },
    );
  }

  if (normalized === 'sh' || normalized === 'bash' || normalized === 'shell' || normalized === 'zsh') {
    const cmds = new Set([
      'pi', 'claude', 'codex', 'muse', 'npm', 'npx', 'bun', 'node', 'python3',
      'git', 'export', 'cd', 'cp', 'mkdir', 'curl', 'gh', 'xcodebuild',
    ]);
    return highlightWith(
      /(#[^\n]*|&quot;[^&]*?&quot;|'[^']*'|(?<=^|\s)--?[a-zA-Z0-9_-]+|\b[A-Z_][A-Z0-9_]{2,}(?==)|\b[a-zA-Z0-9_.-]+\b)/gm,
      (m) => {
        if (m.startsWith('#')) return 'comment';
        if (m.startsWith('&quot;') || m.startsWith("'")) return 'string';
        if (m.startsWith('-')) return 'flag';
        if (/^[A-Z_][A-Z0-9_]{2,}$/.test(m)) return 'var';
        if (cmds.has(m)) return 'keyword';
        return null;
      },
    );
  }

  if (normalized === 'html' || normalized === 'xml') {
    return highlightWith(
      /(&lt;!--[\s\S]*?--&gt;|&lt;\/?[a-zA-Z0-9_-]+|\/?&gt;|&quot;[^&]*?&quot;|\b[a-zA-Z0-9_-]+(?==))/g,
      (m) => {
        if (m.startsWith('&lt;!--')) return 'comment';
        if (m.startsWith('&lt;') || m === '&gt;' || m === '/&gt;') return 'tag';
        if (m.startsWith('&quot;')) return 'string';
        return 'attr';
      },
    );
  }

  if (normalized === 'json' || normalized === 'js' || normalized === 'ts' || normalized === 'javascript' || normalized === 'typescript') {
    const kw = new Set([
      'const', 'let', 'var', 'function', 'return', 'import', 'export', 'from',
      'async', 'await', 'if', 'else', 'for', 'of', 'in', 'new', 'true', 'false',
      'null', 'type', 'interface', 'readonly',
    ]);
    return highlightWith(
      /(\/\/[^\n]*|&quot;[^&]*?&quot;|'[^']*'|\b[A-Za-z_][A-Za-z0-9_]*\b|\b\d+(?:\.\d+)?\b)/g,
      (m) => {
        if (m.startsWith('//')) return 'comment';
        if (m.startsWith('&quot;') || m.startsWith("'")) return 'string';
        if (/^\d/.test(m)) return 'number';
        if (kw.has(m)) return 'keyword';
        return null;
      },
    );
  }

  return escaped;
}

export function renderCodeBlock(code, lang) {
  const cleanCode = code.replace(/\n$/, '');
  const safeLang = (lang || '').trim().toLowerCase();
  const label = safeLang && safeLang !== 'text' ? escapeHtml(safeLang) : 'code';
  return `<div class="code-block-wrapper"><div class="code-block-bar"><span class="code-lang">${label}</span><button class="code-copy-button" type="button" aria-label="Copy code" title="Copy to clipboard">Copy</button></div><pre class="code-block"><code data-lang="${escapeHtml(safeLang)}">${highlightCode(cleanCode, safeLang)}</code></pre></div>`;
}

// Renders inline markdown: code spans, images, links, strong, em, strikethrough.
function renderInline(raw, ctx) {
  // Protect inline code spans first so markdown characters inside them are untouched.
  const codePlaceholders = [];
  let text = raw.replace(/`([^`]+)`/g, (_, inner) => {
    const id = codePlaceholders.length;
    codePlaceholders.push(`<code>${escapeHtml(inner)}</code>`);
    return `\u0000CODE${id}\u0000`;
  });

  // Escape raw HTML except a tiny safe allowlist (<kbd>, <br>, <sup>, <sub>)
  // and valid HTML character entities (e.g. &rsquo;, &mdash;, &#8217;).
  const safeTags = [];
  text = text.replace(/<\/?(?:kbd|br|sup|sub)(?:\s*\/)?>|&(?:[a-zA-Z][a-zA-Z0-9]+|#\d+|#x[0-9a-fA-F]+);/gi, (m) => {
    const id = safeTags.length;
    safeTags.push(m);
    return `\u0000TAG${id}\u0000`;
  });
  text = escapeHtml(text);

  // Images: ![alt](src)
  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g, (_, alt, src, title) => {
    const resolved = ctx.resolveImage ? ctx.resolveImage(src) : src;
    if (resolved && typeof resolved === 'object' && resolved.inlineSvg) {
      const id = safeTags.length;
      safeTags.push(resolved.inlineSvg);
      return `<figure class="md-figure md-figure--svg">\u0000TAG${id}\u0000${alt ? `<figcaption>${alt}</figcaption>` : ''}</figure>`;
    }
    const titleAttr = title ? ` title="${title}"` : '';
    const id = safeTags.length;
    if (resolved && typeof resolved === 'object' && resolved.light && resolved.dark) {
      safeTags.push(
        `<img class="theme-img theme-img--light" src="${escapeHtml(resolved.light)}" alt="${alt}"${titleAttr} loading="lazy">` +
        `<img class="theme-img theme-img--dark" src="${escapeHtml(resolved.dark)}" alt="${alt}"${titleAttr} loading="lazy">`,
      );
    } else {
      safeTags.push(`<img src="${escapeHtml(resolved)}" alt="${alt}"${titleAttr} loading="lazy">`);
    }
    return `<figure class="md-figure">\u0000TAG${id}\u0000${alt ? `<figcaption>${alt}</figcaption>` : ''}</figure>`;
  });

  // Links: [text](href)
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g, (_, label, href, title) => {
    const resolved = ctx.resolveLink ? ctx.resolveLink(href) : href;
    const isExternal = /^https?:\/\//.test(resolved) && !resolved.startsWith('https://agentprof.dev');
    const titleAttr = title ? ` title="${title}"` : '';
    const targetAttr = isExternal ? ' target="_blank" rel="noopener"' : '';
    return `<a href="${escapeHtml(resolved)}"${titleAttr}${targetAttr}>${label}</a>`;
  });

  // Autolinks: <https://...>
  text = text.replace(/&lt;(https?:\/\/[^&\s]+)&gt;/g, (_, url) => {
    return `<a href="${url}" target="_blank" rel="noopener">${url}</a>`;
  });

  // Bold + italic
  text = text.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/(^|[\s(])__([^_]+)__(?=[\s).,;:!?]|$)/g, '$1<strong>$2</strong>');
  text = text.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, '<em>$1</em>');
  text = text.replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>');
  text = text.replace(/~~([^~]+)~~/g, '<del>$1</del>');

  // Restore safe tags and inline code spans.
  text = text.replace(/\u0000TAG(\d+)\u0000/g, (_, id) => safeTags[Number(id)]);
  text = text.replace(/\u0000CODE(\d+)\u0000/g, (_, id) => codePlaceholders[Number(id)]);
  return text;
}

function splitTableRow(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  // Split on unescaped pipes outside inline code.
  const cells = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '`') {
      inCode = !inCode;
      cur += ch;
    } else if (ch === '\\' && trimmed[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (ch === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableAlign(line) {
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;
  const aligns = [];
  for (const c of cells) {
    if (!/^:?-{3,}:?$/.test(c)) return null;
    if (c.startsWith(':') && c.endsWith(':')) aligns.push('center');
    else if (c.endsWith(':')) aligns.push('right');
    else aligns.push('left');
  }
  return aligns;
}

/**
 * Renders Markdown to HTML and extracts title, headings, and plain-text summary for search.
 */
export function renderMarkdown(source, options = {}) {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const seenSlugs = new Map();
  const headings = [];
  let title = '';

  const ctx = {
    resolveLink: options.resolveLink,
    resolveImage: options.resolveImage,
  };

  function uniqueSlug(base) {
    const count = seenSlugs.get(base) || 0;
    seenSlugs.set(base, count + 1);
    return count === 0 ? base : `${base}-${count}`;
  }

  const html = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Blank lines
    if (/^\s*$/.test(line)) {
      i++;
      continue;
    }

    // Fenced code block
    const fenceMatch = line.match(/^ {0,3}(`{3,}|~{3,})\s*([^\s`~]*)/);
    if (fenceMatch) {
      const fence = fenceMatch[1];
      const lang = fenceMatch[2] || '';
      const codeLines = [];
      i++;
      while (i < lines.length && !new RegExp(`^ {0,3}${fence[0]}{${fence.length},}\\s*$`).test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // Skip closing fence
      html.push(renderCodeBlock(codeLines.join('\n'), lang));
      continue;
    }

    // Horizontal rule
    if (/^ {0,3}(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      html.push('<hr>');
      i++;
      continue;
    }

    // Heading
    const headingMatch = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const rawText = headingMatch[2].replace(/\s*\{#([\w-]+)\}\s*$/, '');
      const explicitId = headingMatch[2].match(/\{#([\w-]+)\}\s*$/)?.[1];
      const plainText = rawText.replace(/<[^>]+>/g, '').replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').trim();
      if (level === 1 && !title) title = plainText;
      const id = uniqueSlug(explicitId || slugify(plainText));
      if (level >= 2 && level <= 3) {
        headings.push({ level, id, text: plainText });
      }
      const renderedText = renderInline(rawText, ctx);
      const anchor = level >= 2 ? `<a class="anchor" href="#${id}" aria-label="Link to ${escapeHtml(plainText)}">#</a>` : '';
      html.push(`<h${level} id="${id}">${anchor}${renderedText}</h${level}>`);
      i++;
      continue;
    }

    // Blockquote / Callout
    if (/^ {0,3}>\s?/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && /^ {0,3}>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^ {0,3}>\s?/, ''));
        i++;
      }
      const first = quoteLines[0] || '';
      const alertMatch = first.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i);
      if (alertMatch) {
        const kind = alertMatch[1].toLowerCase();
        const inner = renderMarkdown(quoteLines.slice(1).join('\n'), options).html;
        html.push(`<div class="callout callout--${kind}"><div class="callout__title">${alertMatch[1].toUpperCase()}</div>${inner}</div>`);
      } else {
        const inner = renderMarkdown(quoteLines.join('\n'), options).html;
        html.push(`<blockquote>${inner}</blockquote>`);
      }
      continue;
    }

    // GFM Table
    if (line.includes('|') && i + 1 < lines.length) {
      const aligns = parseTableAlign(lines[i + 1]);
      if (aligns) {
        const headers = splitTableRow(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes('|') && !/^\s*$/.test(lines[i])) {
          rows.push(splitTableRow(lines[i]));
          i++;
        }
        const ths = headers
          .map((h, idx) => `<th${aligns[idx] && aligns[idx] !== 'left' ? ` style="text-align:${aligns[idx]}"` : ''}>${renderInline(h, ctx)}</th>`)
          .join('');
        const trs = rows
          .map((r) => {
            const tds = headers
              .map((_, idx) => `<td${aligns[idx] && aligns[idx] !== 'left' ? ` style="text-align:${aligns[idx]}"` : ''}>${renderInline(r[idx] || '', ctx)}</td>`)
              .join('');
            return `<tr>${tds}</tr>`;
          })
          .join('');
        html.push(`<div class="table-wrap"><table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`);
        continue;
      }
    }

    // Unordered or ordered list (with indented continuation & fenced code blocks inside items)
    const listMatch = line.match(/^( *)([-*+]|\d+\.)\s+(.*)$/);
    if (listMatch) {
      const ordered = /^\d+\./.test(listMatch[2]);
      const baseIndent = listMatch[1].length;
      const contentIndent = baseIndent + listMatch[2].length + 1;
      const tag = ordered ? 'ol' : 'ul';
      const items = [];

      while (i < lines.length) {
        const cur = lines[i];
        const m = cur.match(/^( *)([-*+]|\d+\.)\s+(.*)$/);
        const curOrdered = m ? /^\d+\./.test(m[2]) : false;
        if (!m || m[1].length !== baseIndent || curOrdered !== ordered) break;

        const itemLines = [m[3]];
        let inFence = false;
        let fenceChar = '';
        let fenceLen = 0;
        i++;
        while (i < lines.length) {
          const next = lines[i];
          if (inFence) {
            const stripped = next.replace(new RegExp(`^ {0,${contentIndent}}`), '');
            itemLines.push(stripped);
            if (new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}\\s*$`).test(stripped)) {
              inFence = false;
            }
            i++;
            continue;
          }
          if (/^\s*$/.test(next)) {
            // Look ahead past consecutive blank lines.
            let look = i + 1;
            while (look < lines.length && /^\s*$/.test(lines[look])) look++;
            if (look < lines.length) {
              const afterBlank = lines[look];
              // Indented continuation block (e.g. paragraph or code block inside this list item)
              if (new RegExp(`^ {${baseIndent + 2},}\\S`).test(afterBlank)) {
                itemLines.push('');
                i++;
                continue;
              }
              // Next sibling item in the same loose list: end this item, let outer loop pick up sibling
              const sibling = afterBlank.match(/^( *)([-*+]|\d+\.)\s+/);
              if (sibling && sibling[1].length === baseIndent && /^\d+\./.test(sibling[2]) === ordered) {
                i = look;
                break;
              }
            }
            break;
          }
          const nextItem = next.match(/^( *)([-*+]|\d+\.)\s+/);
          if (nextItem && nextItem[1].length <= baseIndent) break;
          const stripped = next.replace(new RegExp(`^ {0,${contentIndent}}`), '');
          const fm = stripped.match(/^ {0,3}(`{3,}|~{3,})/);
          if (fm) {
            inFence = true;
            fenceChar = fm[1][0];
            fenceLen = fm[1].length;
          }
          itemLines.push(stripped);
          i++;
        }
        items.push(itemLines.join('\n'));
      }

      const renderedItems = items.map((itemText) => {
        if (itemText.includes('\n\n') || /^(`{3,}|[-*+] |\d+\. )/m.test(itemText)) {
          return `<li>${renderMarkdown(itemText, options).html}</li>`;
        }
        return `<li>${renderInline(itemText.replace(/\n/g, ' '), ctx)}</li>`;
      });
      html.push(`<${tag}>${renderedItems.join('')}</${tag}>`);
      continue;
    }

    // Standalone raw HTML block (e.g. <details>, <div class="...">)
    if (/^<(?:div|details|summary|section|figure)\b/i.test(line.trim())) {
      const rawBlock = [line];
      i++;
      while (i < lines.length && !/^\s*$/.test(lines[i])) {
        rawBlock.push(lines[i]);
        i++;
      }
      html.push(rawBlock.join('\n'));
      continue;
    }

    // Paragraph
    const paraLines = [line.trim()];
    i++;
    while (
      i < lines.length &&
      !/^\s*$/.test(lines[i]) &&
      !/^(#{1,6}\s| {0,3}(`{3,}|~{3,})| {0,3}>\s?| {0,3}(?:---+|\*\*\*+|___+)\s*$|(?: *)([-*+]|\d+\.)\s+)/.test(lines[i])
    ) {
      // Stop if next line begins a table
      if (lines[i].includes('|') && i + 1 < lines.length && parseTableAlign(lines[i + 1])) break;
      paraLines.push(lines[i].trim());
      i++;
    }
    const paraText = paraLines.join(' ');
    const renderedPara = renderInline(paraText, ctx);
    // Standalone image figure shouldn't be wrapped in <p>
    if (/^<figure class="md-figure\b/.test(renderedPara) && renderedPara.endsWith('</figure>')) {
      html.push(renderedPara);
    } else if (/^(NOTE|TIP|WARNING):\s*/.test(paraText)) {
      const kind = paraText.match(/^(NOTE|TIP|WARNING):/)[1].toLowerCase();
      html.push(`<div class="callout callout--${kind}"><p>${renderedPara}</p></div>`);
    } else {
      html.push(`<p>${renderedPara}</p>`);
    }
  }

  const plainText = source
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]+`/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[#*_>|~-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    html: html.join('\n'),
    title,
    headings,
    plainText,
  };
}
