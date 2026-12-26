/**
 * Safe WYSIWYG rich-text helpers for notes, free texts, concept nodes, and edge labels.
 * Accepts either sanitized HTML (from contenteditable) or legacy Markdown-lite (`**`, `*`, `__`),
 * renders clean safe HTML inside Nodaria, and strips formatting cleanly when exporting to PDF.
 */

const ALLOWED_TAGS = new Set([
  'b',
  'strong',
  'i',
  'em',
  'u',
  'span',
  'ul',
  'ol',
  'li',
  'br',
  'div',
  'p',
]);

const SAFE_COLOR_REGEX = /^(#[0-9a-fA-F]{3,8}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\))$/;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatLegacyInline(escapedLine: string): string {
  let out = escapedLine;
  out = out.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/__(.+?)__/g, '<u>$1</u>');
  out = out.replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, '<em>$1</em>');
  return out;
}

function legacyMarkdownToHtml(raw: string): string {
  const lines = escapeHtml(raw).split(/\r?\n/);
  const parts: string[] = [];
  let inList = false;

  for (const line of lines) {
    const listMatch = /^\s*[-•]\s+(.*)$/.exec(line);
    if (listMatch) {
      if (!inList) {
        parts.push('<ul class="note-fmt-list">');
        inList = true;
      }
      parts.push(`<li>${formatLegacyInline(listMatch[1])}</li>`);
    } else {
      if (inList) {
        parts.push('</ul>');
        inList = false;
      }
      if (line.trim().length === 0) {
        parts.push('<br />');
      } else {
        parts.push(`<div>${formatLegacyInline(line)}</div>`);
      }
    }
  }

  if (inList) {
    parts.push('</ul>');
  }

  return parts.join('');
}

function sanitizeDomNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return escapeHtml(node.textContent ?? '');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return '';
  }

  const el = node as HTMLElement;
  let tag = el.tagName.toLowerCase();

  // Map deprecated <font color="..."> created by document.execCommand('foreColor') into <span style="color:...">
  if (tag === 'font') {
    const fontColor = (el.getAttribute('color') ?? '').trim();
    const inner = Array.from(el.childNodes).map(sanitizeDomNode).join('');
    if (SAFE_COLOR_REGEX.test(fontColor)) {
      return `<span style="color:${fontColor}">${inner}</span>`;
    }
    return inner;
  }

  const inner = Array.from(el.childNodes).map(sanitizeDomNode).join('');
  if (!ALLOWED_TAGS.has(tag)) {
    return inner;
  }

  if (tag === 'br') {
    return '<br />';
  }

  let attrs = '';
  if (tag === 'span') {
    const color = el.style?.color?.trim() ?? '';
    if (color && SAFE_COLOR_REGEX.test(color)) {
      attrs = ` style="color:${color}"`;
    }
  } else if (tag === 'ul') {
    attrs = ' class="note-fmt-list"';
  }

  if (tag === 'b') tag = 'strong';
  if (tag === 'i') tag = 'em';

  return `<${tag}${attrs}>${inner}</${tag}>`;
}

export function sanitizeRichHtml(rawHtml: string | null | undefined): string {
  if (!rawHtml || !rawHtml.trim()) {
    return '';
  }

  if (typeof document === 'undefined') {
    return escapeHtml(rawHtml);
  }

  const container = document.createElement('div');
  container.innerHTML = rawHtml;
  return Array.from(container.childNodes).map(sanitizeDomNode).join('').trim();
}

/**
 * Converts stored note/node/edge content (either rich HTML or legacy Markdown-lite)
 * into clean, safe HTML ready to render or edit visually.
 */
export function renderFormattedNoteHtml(raw: string | null | undefined): string {
  if (!raw || !raw.trim()) {
    return '';
  }
  if (/<\/?(strong|b|em|i|u|span|div|p|br|ul|ol|li|font)\b/i.test(raw)) {
    return sanitizeRichHtml(raw);
  }
  return legacyMarkdownToHtml(raw);
}

/**
 * Extracts clean plain text (no HTML tags and no Markdown markers)
 * for external PDF readers, search, duplicate detection, and tooltips.
 */
export function stripNoteFormatting(raw: string | null | undefined): string {
  if (!raw) {
    return '';
  }
  let text = raw;
  if (/<\/?[a-z][^>]*>/i.test(text)) {
    if (typeof document !== 'undefined') {
      const div = document.createElement('div');
      div.innerHTML = text
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(div|p|li)>/gi, '\n');
      text = div.textContent ?? '';
    } else {
      text = text.replace(/<[^>]+>/g, '');
    }
  }

  return text
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
