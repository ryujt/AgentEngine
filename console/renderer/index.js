import DOMPurify from 'dompurify';
import { initMarkdownRenderer } from './vendor/markdown-renderer.js';
import { preprocessSmartMd, applySmartTableSpecs } from './vendor/smartmd.js';
import { generateBlockHash, parseMarkdownToBlocks } from './vendor/block-parser.js';
import LayoutToHTML from './vendor/layout.js';
import { prepareRenderSource, createFormBlockRenderer, formErrorLines, FORM_PENDING_TEXT, FORM_ERROR_TITLE } from './form-mask.js';
import './style.css';

let mermaidModule;
function loadMermaid() {
  mermaidModule ??= import('mermaid').then(({ default: mermaid }) => {
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'neutral', htmlLabels: false, flowchart: { htmlLabels: false }, secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering', 'maxEdges', 'htmlLabels', 'flowchart', 'themeCSS', 'themeVariables', 'theme', 'fontFamily', 'fontSize'], suppressErrorRendering: true });
    return mermaid;
  });
  return mermaidModule;
}

const versions = new WeakMap();
let diagramId = 0;
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sanitize = (html) => DOMPurify.sanitize(html, {
  USE_PROFILES: { html: true, svg: true, svgFilters: true },
  FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'textarea', 'button', 'video', 'audio', 'foreignObject'],
  FORBID_ATTR: ['srcdoc', 'formaction', 'autofocus'],
});

function safeFragment(html) {
  const template = document.createElement('template');
  // Preserve only SmartMD's table comments across sanitization without allowing
  // arbitrary comment content or placing unsanitized HTML into a live DOM.
  template.innerHTML = sanitize(html.replace(/<!--(SMART_TABLE_(?:SPEC|ALIGN):[^<>]*?)-->/g, (_, marker) => `<span data-smart-table-marker="${escapeHtml(marker)}"></span>`));
  // Marked emits disabled inputs for GFM task lists. Preserve their two states
  // as inert text before any fragment reaches the live DOM; keep no inputs.
  for (const input of template.content.querySelectorAll('input')) {
    if (input.type !== 'checkbox' || !input.disabled) { input.remove(); continue; }
    const check = document.createElement('span');
    check.className = 'smart-task-checkbox';
    check.setAttribute('role', 'checkbox'); check.setAttribute('aria-checked', String(input.checked)); check.setAttribute('aria-disabled', 'true');
    check.textContent = input.checked ? '☑' : '☐'; input.replaceWith(check);
  }
  for (const node of template.content.querySelectorAll('[data-smart-table-marker]')) node.replaceWith(document.createComment(node.dataset.smartTableMarker));
  for (const link of template.content.querySelectorAll('a')) {
    let external = false;
    try { external = new URL(link.getAttribute('href') || '', window.location.href).origin !== window.location.origin; } catch {}
    if (external) { link.target = '_blank'; link.rel = 'noopener noreferrer'; }
    else { link.removeAttribute('target'); link.removeAttribute('rel'); }
  }
  for (const media of template.content.querySelectorAll('img, image')) {
    const src = media.getAttribute('src') || media.getAttribute('href') || media.getAttribute('xlink:href') || '';
    if (!/^(https?:\/\/|\/(?!\/)|data:image\/(?:png|jpeg|webp);base64,)/i.test(src)) media.remove();
  }
  return template.content;
}

function safeMermaidFragment(svg) {
  const fragment = safeFragment(svg);
  // Mermaid's generated SVG relies on its embedded CSS for node and label
  // colors. Never put that stylesheet into the host document: themeCSS and
  // class definitions may contain user input. Parse it without adopting the
  // sheet, then copy only inert presentation declarations into this SVG.
  const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const allowed = new Set(['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'opacity', 'fill-opacity', 'stroke-opacity', 'font-size', 'font-weight', 'font-family', 'text-anchor', 'dominant-baseline', 'color', 'background-color', 'white-space']);
  const unsafeValue = (value) => /url\s*\(|expression\s*\(|var\s*\(|@|javascript:/i.test(value);
  for (const node of fragment.querySelectorAll('[style]')) {
    for (const property of [...node.style]) {
      if ((!allowed.has(property) && !(node.tagName.toLowerCase() === 'svg' && property === 'max-width')) || unsafeValue(node.style.getPropertyValue(property))) node.style.removeProperty(property);
    }
  }
  for (const node of fragment.querySelectorAll('*')) {
    for (const attribute of ['fill', 'stroke', 'filter', 'clip-path', 'mask', 'marker-start', 'marker-mid', 'marker-end']) {
      const value = node.getAttribute(attribute);
      if (value && /url\s*\(/i.test(value) && !/^url\(\s*#[\w-]+\s*\)$/.test(value)) node.removeAttribute(attribute);
    }
  }
  for (const style of parsed.querySelectorAll('style')) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(style.textContent.replace(/@import\s[^;]*;/gi, ''));
    for (const rule of sheet.cssRules) {
      if (!(rule instanceof CSSStyleRule)) continue;
      let nodes;
      try { nodes = fragment.querySelectorAll(rule.selectorText); } catch { continue; }
      for (const property of rule.style) {
        const value = rule.style.getPropertyValue(property);
        if (!allowed.has(property) || unsafeValue(value)) continue;
        for (const node of nodes) node.style.setProperty(property, value, rule.style.getPropertyPriority(property));
      }
    }
  }
  return fragment;
}

function restoreDslLabelText(fragment) {
  // The snapshot converter encodes punctuation as Mermaid #40;/#quot; tokens.
  // With htmlLabels:false, Mermaid leaves their HTML entities in SVG text.
  // Decode only that finite punctuation set, once, after sanitization; changing
  // Text.data never interprets a label as HTML or modifies attributes/styles.
  const punctuation = { '&quot;': '"', '&#40;': '(', '&#41;': ')', '&#64;': '@', '&#91;': '[', '&#93;': ']', '&#123;': '{', '&#125;': '}' };
  for (const label of fragment.querySelectorAll('.node text, .edgeLabel text')) {
    const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
    const parts = []; let content = ''; let text;
    while ((text = walker.nextNode())) {
      parts.push({ text, start: content.length, end: content.length + text.data.length });
      content += text.data;
    }
    // Mermaid may wrap in the middle of an entity across multiple tspans.
    // Work backwards through logical label offsets so only Text.data changes
    // and existing SVG typography/structure remains intact.
    const matches = [...content.matchAll(/&&?#(?:40|41|64|91|93|123|125);|&quot;/g)];
    for (const match of matches.reverse()) {
      let replacement = match[0].startsWith('&&') ? match[0].slice(1) : punctuation[match[0]];
      for (const part of parts) {
        if (part.end <= match.index || part.start >= match.index + match[0].length) continue;
        const start = Math.max(0, match.index - part.start);
        const end = Math.min(part.end - part.start, match.index + match[0].length - part.start);
        part.text.data = part.text.data.slice(0, start) + replacement + part.text.data.slice(end);
        replacement = '';
      }
    }
  }
}

function addHeadingAnchors(fragment) {
  const used = new Set([...fragment.querySelectorAll('[id]')].map(node => node.id));
  for (const heading of fragment.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
    const base = (heading.textContent || '').toLowerCase().trim().replace(/[^\p{L}\p{N}\p{M}_\s-]/gu, '').replace(/[\s-]+/g, '-') || 'section';
    let id = base; let suffix = 1;
    while (used.has(id)) id = `${base}-${suffix++}`;
    used.add(id); heading.id = id;
  }
}

function approximateSourceRange(block, originalBlocks, markdown, renderedText, afterLine) {
  const exact = originalBlocks.find((candidate) => candidate.startLine >= afterLine && candidate.content === block.content);
  if (exact) return { lineStart: exact.startLine, lineEnd: exact.endLine, approx: false };
  const snippet = renderedText.trim().split('\n').find((line) => line.trim().length > 2)?.trim();
  if (snippet) {
    const start = markdown.split('\n').slice(0, Math.max(0, afterLine - 1)).join('\n').length;
    const index = markdown.indexOf(snippet, start);
    if (index >= 0) {
      const lineStart = markdown.slice(0, index).split('\n').length;
      const candidate = originalBlocks.find((item) => item.startLine <= lineStart && item.endLine >= lineStart);
      if (candidate) return { lineStart: candidate.startLine, lineEnd: candidate.endLine, approx: false };
    }
  }
  const candidate = originalBlocks.find((item) => item.startLine >= afterLine && item.type === block.type) || originalBlocks.find((item) => item.endLine >= block.startLine);
  return { lineStart: candidate?.startLine || block.startLine, lineEnd: candidate?.endLine || block.endLine, approx: true };
}

// Fill one sanitized form slot with inert text (pending / errors) and source
// metadata. Controls are mounted by the app (FormMount) into valid slots only.
function decorateFormSlot(slot, form) {
  slot.dataset.sourceLineStart = form.startLine;
  slot.dataset.sourceLineEnd = form.endLine;
  if (!form.closed) {
    slot.classList.add('smartmd-form-pending');
    slot.setAttribute('role', 'status');
    slot.textContent = FORM_PENDING_TEXT;
    return;
  }
  if (!form.spec) {
    slot.classList.add('smartmd-form-error');
    const title = document.createElement('div');
    title.className = 'smartmd-form-error-title';
    title.textContent = FORM_ERROR_TITLE;
    const list = document.createElement('ul');
    for (const line of formErrorLines(form)) {
      const item = document.createElement('li');
      item.textContent = line;
      list.append(item);
    }
    slot.replaceChildren(title, list);
    return;
  }
  slot.dataset.formId = form.formId;
}

// Keep fenced examples (including JSON and SmartMD-looking strings) out of the
// document directive pass. Directives can render a nested fence into HTML,
// so restore its body as escaped text in that case.
function preprocessDocument(source) {
  let prefix = 'SMARTMDFENCE';
  while (source.includes(prefix)) prefix += '_';
  const codeLines = [];
  const protectedSource = parseMarkdownToBlocks(source).map(block => {
    if (block.type !== 'code_fence' || block.language === 'text') return block.content;
    const lines = block.content.split('\n');
    const opener = lines.shift();
    const closer = /^\s*(?:`{3,}|~{3,})\s*$/.test(lines.at(-1)) ? lines.pop() : undefined;
    if (!lines.length) return block.content;
    const protectedLines = lines.map(line => {
      const index = codeLines.length;
      codeLines.push(line);
      return prefix + index + '_';
    });
    if (closer !== undefined) protectedLines.push(closer);
    return [opener, ...protectedLines].join('\n');
  }).join('\n');
  const transformed = preprocessSmartMd(protectedSource);
  const blocks = parseMarkdownToBlocks(transformed);
  const marker = new RegExp(prefix + '(\\d+)_', 'g');
  for (const block of blocks) {
    if (!block.content.includes(prefix)) continue;
    block.content = block.content.replace(marker, (_, index) =>
      block.type === 'code_fence' ? codeLines[index] : escapeHtml(codeLines[index]));
    block.hash = generateBlockHash(block.content);
  }
  return { blocks, transformed: blocks.map(block => block.content).join('\n') };
}

/** Current render version of an element (renders bump it; stale work compares). */
export function getRenderVersion(element) {
  return versions.get(element) || 0;
}

/**
 * Pipeline: prepareRenderSource (prepareForms masking → escapeRawHtml → bindings) →
 * vendor preprocess/block parser → per-block marked with the form `code`
 * wrapper → DOMPurify (unchanged settings) → safeFragment → source line ranges.
 * Options: formBindings(formId, fieldId) → string|null (A21) and onRendered,
 * called synchronously once the DOM is in place (before async diagrams) with
 * {forms, version}. The result adds `forms` and `version`.
 */
export async function renderSmartMarkdown(markdown, element, { formBindings, onRendered, renderDiagrams = true } = {}) {
  const version = (versions.get(element) || 0) + 1;
  versions.set(element, version);
  element.classList.add('smartmd-document');
  const source = String(markdown || '').replace(/\r\n?/g, '\n');
  // Specs are parsed from the original text; the masked text keeps every line
  // so line numbers below still refer to the caller's markdown.
  const { masked, forms, source: escaped } = prepareRenderSource(source, { bindings: formBindings });
  const { blocks, transformed } = preprocessDocument(escaped);
  const originalBlocks = parseMarkdownToBlocks(masked);
  const fragment = document.createDocumentFragment();
  let afterLine = 1;
  const renderBlock = createFormBlockRenderer(initMarkdownRenderer(), { count: forms.length });
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index];
    const wrapper = document.createElement('div');
    wrapper.dataset.blockIndex = index;
    wrapper.dataset.blockHash = block.hash;
    wrapper.dataset.blockLine = block.startLine;
    wrapper.dataset.blockType = block.type;
    if (block.type !== 'empty') {
      try {
        wrapper.append(safeFragment(renderBlock(block)));
        if (block.type === 'code_fence') {
          const language = block.language?.toLowerCase();
          const lines = block.content.split('\n');
          const body = lines.slice(1, /^\s*(?:`{3,}|~{3,})\s*$/.test(lines.at(-1)) ? -1 : undefined).join('\n');
          for (const diagram of wrapper.querySelectorAll('.mermaid,.jobflow-diagram,.layout-diagram')) Object.assign(diagram.dataset, { lang: language, source: body });
        }
      }
      catch {
        // Bad user DSL must remain editable rather than blanking the document.
        const fallback = document.createElement('pre');
        fallback.className = 'smartmd-render-error';
        fallback.textContent = block.content;
        wrapper.append(fallback);
      }
    }
    const slots = [...wrapper.querySelectorAll('.smartmd-form[data-form-index]')];
    for (const slot of slots) {
      const form = forms[Number(slot.dataset.formIndex)];
      if (form) decorateFormSlot(slot, form);
      else slot.remove();
    }
    const fenceForm = block.type === 'code_fence' && slots.length === 1 && wrapper.children.length === 1 ? forms[Number(slots[0].dataset.formIndex)] : null;
    const range = fenceForm ? { lineStart: fenceForm.startLine, lineEnd: fenceForm.endLine, approx: false } : approximateSourceRange(block, originalBlocks, masked, wrapper.textContent, afterLine);
    Object.assign(wrapper.dataset, { sourceLineStart: range.lineStart, sourceLineEnd: range.lineEnd, sourceApprox: String(range.approx) });
    if (block.type !== 'empty') afterLine = range.lineEnd + 1;
    fragment.append(wrapper);
  }
  applySmartTableSpecs(fragment);
  addHeadingAnchors(fragment);
  element.replaceChildren(fragment);
  if (typeof onRendered === 'function') {
    try { onRendered({ forms, version }); } catch { /* A caller failure must not break document rendering. */ }
  }
  if (element.querySelector('.layout-diagram') && !document.getElementById('smartmd-layout-styles')) {
    const style = document.createElement('style');
    style.id = 'smartmd-layout-styles';
    style.textContent = LayoutToHTML.generateStyle();
    document.head.append(style);
  }
  // Rendering is sequential and detached from Mermaid's document-wide scanner;
  // stale async renders cannot overwrite a newer document or another session.
  for (const node of renderDiagrams ? element.querySelectorAll('.mermaid') : []) {
    if (versions.get(element) !== version) break;
    const code = node.textContent;
    try {
      const safeCode = code.replace(/url\(\s*(?!#)[^)]*\)/gi, 'none');
      const mermaid = await loadMermaid();
      if (versions.get(element) !== version || !element.contains(node)) break;
      const { svg } = await mermaid.render(`smartmd-diagram-${++diagramId}`, safeCode);
      if (versions.get(element) !== version || !element.contains(node)) break;
      const rendered = safeMermaidFragment(svg);
      if (node.matches('.navigation-diagram,.state-diagram')) restoreDslLabelText(rendered);
      node.replaceChildren(rendered);
      node.dataset.processed = 'true';
      node.dataset.diagramSource = code;
    } catch {
      if (versions.get(element) !== version || !element.contains(node)) break;
      node.classList.add('smartmd-render-error');
      node.textContent = code;
      node.title = '다이어그램 문법을 확인해 주세요.';
    }
  }
  return { blocks, transformed, forms, version };
}

export const renderDocument = renderSmartMarkdown;

function sharedEdge(left, right, fromEnd = false) {
  let length = 0;
  while (length < left.length && length < right.length && left[fromEnd ? left.length - 1 - length : length] === right[fromEnd ? right.length - 1 - length : length]) length++;
  return length;
}

function selectedSourceOffset(text, quote, selection, block) {
  const candidates = [];
  for (let at = text.indexOf(quote); at >= 0; at = text.indexOf(quote, at + Math.max(1, quote.length))) candidates.push(at);
  if (candidates.length === 1) return candidates[0];
  if (!candidates.length || !selection?.rangeCount || selection.isCollapsed) return -1;
  const range = selection.getRangeAt(0);
  if (!block.contains(range.startContainer) || !block.contains(range.endContainer)) return -1;
  const prefix = document.createRange();
  prefix.selectNodeContents(block);
  prefix.setEnd(range.startContainer, range.startOffset);
  const suffix = document.createRange();
  suffix.selectNodeContents(block);
  suffix.setStart(range.endContainer, range.endOffset);
  const rawSelection = range.toString();
  const before = (prefix.toString() + (rawSelection.match(/^\s*/)?.[0] || '')).slice(-120);
  const after = ((rawSelection.match(/\s*$/)?.[0] || '') + suffix.toString()).slice(0, 120);
  const visible = block.textContent || '';
  const visibleOffsets = [];
  for (let at = visible.indexOf(quote); at >= 0; at = visible.indexOf(quote, at + Math.max(1, quote.length))) visibleOffsets.push(at);
  const selectedVisibleOffset = prefix.toString().length + (rawSelection.match(/^\s*/)?.[0].length || 0);
  const occurrence = visibleOffsets.indexOf(selectedVisibleOffset);
  // Formatting can split text nodes but does not change the occurrence order.
  // Extra quote text in Markdown URLs/attributes makes this path ambiguous.
  if (block.dataset.sourceApprox !== 'true' && visibleOffsets.length === candidates.length && occurrence >= 0) return candidates[occurrence];
  // DOM positions distinguish repeated words within one paragraph. Markdown
  // syntax can prevent an exact context match; never guess when scores tie.
  const ranked = candidates.map((offset) => ({ offset, score: sharedEdge(text.slice(Math.max(0, offset - 120), offset), before, true) + sharedEdge(text.slice(offset + quote.length, offset + quote.length + 120), after) })).sort((a, b) => b.score - a.score);
  return ranked[0].score >= 3 && ranked[0].score > ranked[1].score ? ranked[0].offset : -1;
}

/** CSS pixel coordinates relative to the full document element, not viewport. */
export function locateAnchor(event, element, markdown) {
  const target = event.target instanceof Element ? event.target : event.target?.parentElement;
  // Form widgets own their clicks: no document marks inside a form (per-form
  // mark handles are deferred).
  if (target?.closest('[data-widget-id], .smartmd-form')) return null;
  const block = target?.closest('[data-block-index]');
  if (!block || !element.contains(block)) return null;
  const selection = window.getSelection();
  const isLocal = selection?.anchorNode && block.contains(selection.anchorNode) && block.contains(selection.focusNode);
  let selectedText = isLocal ? selection.toString().trim() : '';
  if (!selectedText) selectedText = (target?.closest('td, th, p, li, h1, h2, h3, h4, code, text')?.textContent || target?.textContent || block.textContent || '').trim().slice(0, 300);
  if (!selectedText) selectedText = block.dataset.lang || '선택한 위치';
  selectedText = selectedText.slice(0, 1000);
  let lineStart = Number(block.dataset.sourceLineStart || block.dataset.blockLine || 1);
  let lineEnd = Number(block.dataset.sourceLineEnd || lineStart);
  let approx = block.dataset.sourceApprox === 'true';
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n');
  const localContext = lines.slice(lineStart - 1, lineEnd).join('\n');
  const contextStart = lines.slice(0, lineStart - 1).join('\n').length + (lineStart > 1 ? 1 : 0);
  const localOffset = selectedSourceOffset(localContext, selectedText, isLocal ? selection : null, block);
  if (localOffset >= 0) {
    lineStart += localContext.slice(0, localOffset).split('\n').length - 1;
    lineEnd = lineStart + selectedText.split('\n').length - 1;
    // Keep uncertainty from the block-to-source mapping even if its quote is
    // unique inside the candidate block.
  } else approx = true;
  const rect = element.getBoundingClientRect();
  return {
    selectedText,
    context: lines.slice(Math.max(0, lineStart - 2), Math.min(lines.length, lineEnd + 1)).join('\n').slice(0, 6000),
    lineStart, lineEnd, approx,
    ...(!approx && localOffset >= 0 ? { sourceStart: contextStart + localOffset, sourceEnd: contextStart + localOffset + selectedText.length } : {}),
    blockIndex: Number(block.dataset.blockIndex),
    x: Math.max(0, event.clientX - rect.left),
    y: Math.max(0, event.clientY - rect.top),
  };
}

export function getMarkContext({ event, element, markdown, revision, number }) {
  const anchor = locateAnchor(event, element, markdown);
  return anchor ? { ...anchor, revision, number } : null;
}
