// Form fence adapter for the SmartMD renderer (no DOM, no vendor changes).
//
// prepareForms() runs before the vendor pipeline: it optionally resolves
// `{{form.<id>.<field>}}` bindings (A21), then replaces every ```form fence
// with a placeholder fence of the same line count, so vendor preprocessing
// (`{…}` removal, `{{var}}` → <code>, `:::` directives) never touches a spec.
// Specs are parsed from the original text by the shared form-spec module.
//
// wrapFormCodeRenderer() wraps a marked renderer's `code` hook: a masked form
// fence becomes an empty `div.smartmd-form[data-form-index]` slot. Controls are
// created later by the app (FormMount) after DOMPurify, never by Markdown.
import { marked } from 'marked';
import { maskFormFences, resolveFormBindings, FORM_LIMITS, FORM_PLACEHOLDER_RE, FORM_INFO_PLACEHOLDER_RE } from './vendor/form-spec.js';
import { parseMarkdownToBlocks } from './vendor/block-parser.js';
import { fixCjkEmphasis } from './vendor/cjk-emphasis.js';
import { isSafeEmptyAnchor } from './anchors.js';

const DUPLICATE_MESSAGE = id => `폼 id '${id}'가 문서 안에서 중복되었습니다.`;
const LIMIT_MESSAGE = `한 문서의 폼은 ${FORM_LIMITS.formsPerDoc}개 이하여야 합니다.`;

/**
 * @param {string} markdown original SmartMD text
 * @param {{bindings?: (formId: string, fieldId: string) => string|null}} [options]
 * @returns {{masked: string, forms: Array<{index:number, formId:string|null, spec:object|null, closed:boolean, errors:Array<{path:string,message:string}>, startLine:number, endLine:number, bodyStartLine:number, bodyEndLine:number}>}}
 *   `masked` has exactly the same number of lines as `markdown`.
 */
export function prepareForms(markdown, { bindings } = {}) {
  const source = String(markdown ?? '').replace(/\r\n?/g, '\n');
  const resolved = typeof bindings === 'function' ? resolveFormBindings(source, bindings) : source;
  const { masked, fences, specs } = maskFormFences(resolved);
  const seen = new Set();
  const forms = fences.map((fence, index) => {
    let spec = specs[index] || null;
    const errors = Array.isArray(fence.errors) ? fence.errors.slice() : [];
    if (spec && index >= FORM_LIMITS.formsPerDoc) { errors.push({ path: '', message: LIMIT_MESSAGE }); spec = null; }
    if (spec && seen.has(spec.id)) { errors.push({ path: 'id', message: DUPLICATE_MESSAGE(spec.id) }); spec = null; }
    if (spec) seen.add(spec.id);
    return {
      index,
      formId: spec ? spec.id : null,
      spec,
      closed: !!fence.closed,
      errors,
      startLine: fence.startLine,
      endLine: fence.endLine,
      bodyStartLine: fence.bodyStartLine,
      bodyEndLine: fence.bodyEndLine,
    };
  });
  return { masked, forms };
}

/**
 * Index of a masked form fence from marked's `code(code, lang)` arguments, or
 * null. The first body line carries `@form:<i>`; a fence without body lines
 * carries it in the info string (`form @form:<i>`). The info string is matched
 * by its first word, never by `lang === 'form'`.
 */
export function formIndexFromCode(code, lang) {
  const info = String(lang ?? '').trim();
  if (info.split(/[ \t]+/, 1)[0] !== 'form') return null;
  const first = String(code ?? '').split('\n', 1)[0].replace(/\r$/, '');
  const body = first.match(FORM_PLACEHOLDER_RE);
  if (body) return Number(body[1]);
  const inInfo = info.match(FORM_INFO_PLACEHOLDER_RE);
  return inInfo ? Number(inInfo[1]) : null;
}

/** HTML of an empty form slot (passes the unchanged DOMPurify settings). */
export function formSlotHtml(index) {
  return `<div class="smartmd-form" data-form-index="${Number(index)}"></div>`;
}

/**
 * Wraps `renderer.code` so masked form fences become slots. Each index is used
 * once and must exist in `count`; anything else (a nested, unmasked ```form
 * block that happens to start with `@form:0`) renders as ordinary code.
 * `allow()` gates slot creation: the renderer passes a function that is true
 * only while a top-level code-fence block is rendered, because only top-level
 * fences are masked — a placeholder inside a quote or list is forged text.
 */
export function wrapFormCodeRenderer(renderer, { count = Infinity, allow = () => true } = {}) {
  const original = renderer.code.bind(renderer);
  const used = new Set();
  renderer.code = function code(text, lang, escaped) {
    const index = formIndexFromCode(text, lang);
    if (index !== null && index < count && !used.has(index) && allow()) {
      used.add(index);
      return formSlotHtml(index);
    }
    return original(text, lang, escaped);
  };
  return renderer;
}

const escapeHtml = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * Raw user HTML is literal except plain line breaks and empty section anchors (which use
 * the same sanitizer as generated markup). Fenced code and diagrams are left
 * untouched so their source remains faithful.
 */
export function escapeRawHtml(markdown) {
  return parseMarkdownToBlocks(markdown).map(block => (block.type === 'code_fence' ? block.content : block.content.replace(/<!--[\s\S]*?-->|<\/?[a-zA-Z][\w:-]*(?:\s[^>]*|\s*\/?)>/g, (html, offset, content) => {
    if (/^<br\s*\/?>$/i.test(html)) return html;
    const start = content.lastIndexOf('\n', offset - 1) + 1;
    const end = content.indexOf('\n', offset);
    const line = content.slice(start, end < 0 ? undefined : end);
    return isSafeEmptyAnchor(line) ? html : escapeHtml(html);
  }))).join('\n');
}

/**
 * String half of the renderer pipeline (no DOM):
 * prepareForms (spec parsing on the original text, same-line masking) →
 * escapeRawHtml → `{{form.*}}` bindings. Bindings are resolved after HTML
 * escaping because resolveFormBindings already Markdown-escapes values
 * (`\<b x="1"\>`); escaping them again would show `&lt;` literally.
 * @returns {{forms: Array, masked: string, source: string}} `masked` = masked
 *   text with bindings (for source line ranges); `source` = input for the
 *   vendor preprocessor. Both keep the original line count.
 */
export function prepareRenderSource(markdown, { bindings } = {}) {
  const { masked, forms } = prepareForms(markdown);
  const bind = text => (typeof bindings === 'function' ? resolveFormBindings(text, bindings) : text);
  return { forms, masked: bind(masked), source: bind(escapeRawHtml(masked)) };
}

/**
 * Per-block Markdown → HTML with the form `code` wrapper. Slots are created
 * only for top-level code-fence blocks (see wrapFormCodeRenderer `allow`).
 * @returns {(block: {type:string, content:string}) => string}
 */
export function createFormBlockRenderer(renderer, { count = Infinity } = {}) {
  let fenceBlock = false;
  const wrapped = wrapFormCodeRenderer(renderer, { count, allow: () => fenceBlock });
  return block => {
    fenceBlock = block.type === 'code_fence';
    try {
      const content = fenceBlock ? block.content : fixCjkEmphasis(block.content);
      return marked.parse(content, { renderer: wrapped });
    } finally { fenceBlock = false; }
  };
}

/** Display text shown in a slot whose fence is still open (streaming/partial). */
export const FORM_PENDING_TEXT = '폼 작성 중…';
/** Heading shown above the parse errors of an invalid form spec. */
export const FORM_ERROR_TITLE = '폼을 표시할 수 없습니다.';

/** Error lines (plain text) of a form slot. */
export function formErrorLines(form) {
  return (form?.errors || []).map(error => `${error.path ? `${error.path}: ` : ''}${error.message}`);
}
