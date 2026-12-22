// SmartMD form widget specification (shared by the app server and the browser).
//
// Pure module: no DOM, no Node built-ins. The only import is the `yaml` package.
// Contract C13 of the SmartMD Chat TO-BE plan. This file is an app-owned
// addition to vendor/ and is NOT part of the tools.camp snapshot checked by
// scripts/sync-renderer.mjs (stage S3 will move it upstream).
import { parseDocument, visit } from 'yaml';

export const FORM_LIMITS = Object.freeze({
  fenceBytes: 16384,
  fields: 30,
  options: 100,
  formsPerDoc: 5,
  idRe: /^[a-z][a-z0-9_-]{0,63}$/,
});

export const FIELD_TYPES = Object.freeze(['text', 'textarea', 'number', 'date', 'daterange', 'select', 'multiselect', 'radio', 'checkbox']);
const DEFERRED_TYPES = new Set(['file']);
const OPTION_TYPES = new Set(['select', 'multiselect', 'radio']);
const TEXT_TYPES = new Set(['text', 'textarea']);
const RANGE_TYPES = new Set(['number', 'date', 'daterange']);
const DEFAULT_MAX_LENGTH = { text: 500, textarea: 5000 };
/** Effective maxLength of a text field when the spec omits it. */
export const DEFAULT_TEXT_MAX_LENGTH = Object.freeze({ ...DEFAULT_MAX_LENGTH });
const MAX_LENGTH_CAP = 20000;

// Same list as renderer/anchors.js `blocked` (safe DOM/global names).
export const RESERVED_IDS = Object.freeze(['constructor', 'prototype', 'window', 'document', 'location', 'top', 'self', 'parent', 'frames', 'name']);
const RESERVED = new Set(RESERVED_IDS);

// App MCP read tools whose results may justify an agent pre-filled value.
export const APP_TOOL_EVIDENCE = Object.freeze(['get_user_profile', 'get_schedule', 'get_leave_balance', 'search_history', 'get_form_values', 'recall_memory']);

const TOP_KEYS = new Set(['id', 'title', 'action', 'submit', 'fields', 'supersedes']);
const FIELD_KEYS = new Set(['id', 'type', 'label', 'options', 'value', 'evidence', 'readonly', 'required', 'maxLength', 'min', 'max', 'placeholder', 'sensitive']);
const ACTION_RE = /^[a-z][a-z0-9_-]{0,31}(?:\.[a-z][a-z0-9_-]{0,31}){0,3}$/;
const EVIDENCE_RE = /^[a-z][a-z0-9_]{0,63}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const YAML_OPTIONS = { version: '1.2', schema: 'core', uniqueKeys: true, maxAliasCount: 0, merge: false, prettyErrors: false };

export const DEFAULT_SUBMIT_LABEL = '제출';
export const UNSUBMITTED_TEXT = '(미제출)';
/** Text of the first body line of a masked form fence: `@form:<index>`. */
export const FORM_PLACEHOLDER_RE = /^@form:(\d+)$/;
/**
 * A masked fence with no body line carries the index in its info string instead
 * (```form @form:<index>); match it against the full info string / marked `lang`.
 */
export const FORM_INFO_PLACEHOLDER_RE = /^form[ \t]+@form:(\d+)$/;

const chars = value => [...String(value)].length;
const utf8Bytes = text => (typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(text).length : unescape(encodeURIComponent(text)).length);
const isPlainObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const isEmpty = value => value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);

// ---------------------------------------------------------------------------
// Fence discovery (CommonMark fenced code blocks)

function splitLines(markdown) {
  return String(markdown ?? '').split('\n');
}
const stripCr = line => (line.endsWith('\r') ? line.slice(0, -1) : line);

function openingFence(line) {
  const match = stripCr(line).match(/^( {0,3})(`{3,}|~{3,})(.*)$/);
  if (!match) return null;
  const [, indent, marker, info] = match;
  // A backtick fence's info string may not contain backticks.
  if (marker[0] === '`' && info.includes('`')) return null;
  return { indent: indent.length, char: marker[0], length: marker.length, info: info.trim() };
}
function isClosingFence(line, open) {
  const match = stripCr(line).match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
  return !!match && match[1][0] === open.char && match[1].length >= open.length;
}
const firstWord = info => info.split(/[ \t]+/, 1)[0] || '';

// Walk all top-level fences; `visit(fence)` sees each one in order.
function scanFences(lines) {
  const fences = [];
  for (let i = 0; i < lines.length; i++) {
    const open = openingFence(lines[i]);
    if (!open) continue;
    let close = -1;
    for (let j = i + 1; j < lines.length; j++) if (isClosingFence(lines[j], open)) { close = j; break; }
    const end = close < 0 ? lines.length - 1 : close;
    fences.push({ open, start: i, end, closed: close >= 0 });
    i = end;
  }
  return fences;
}

function fenceBody(lines, fence) {
  const bodyEnd = fence.closed ? fence.end - 1 : fence.end;
  const body = [];
  for (let k = fence.start + 1; k <= bodyEnd; k++) {
    let line = stripCr(lines[k]);
    // CommonMark: remove up to the opening fence's indentation from content lines.
    if (fence.open.indent) line = line.replace(new RegExp(`^ {0,${fence.open.indent}}`), '');
    body.push(line);
  }
  return { body: body.join('\n'), bodyStartLine: fence.start + 2, bodyEndLine: bodyEnd + 1 };
}

/**
 * Finds ```form fences (info first word exactly `form`). Fences nested inside
 * other fences are ignored. Lines are 1-based. An unclosed fence runs to the
 * end of the document and has closed:false.
 */
export function findFormFences(markdown) {
  const lines = splitLines(markdown);
  const result = [];
  for (const fence of scanFences(lines)) {
    if (firstWord(fence.open.info) !== 'form') continue;
    const { body, bodyStartLine, bodyEndLine } = fenceBody(lines, fence);
    result.push({
      index: result.length,
      startLine: fence.start + 1,
      endLine: fence.end + 1,
      bodyStartLine,
      bodyEndLine,
      body,
      closed: fence.closed,
    });
  }
  return result;
}

// ---------------------------------------------------------------------------
// Value validation

function parseDate(value) {
  if (typeof value !== 'string') return null;
  const match = value.match(DATE_RE);
  if (!match) return null;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return value;
}

function checkDateBounds(field, date) {
  if (typeof field.min === 'string' && date < field.min) return `${field.min} 이후 날짜를 입력하세요.`;
  if (typeof field.max === 'string' && date > field.max) return `${field.max} 이전 날짜를 입력하세요.`;
  return null;
}

/**
 * Validates and normalizes one field value. An empty value is valid here and
 * normalizes to null; `required` is checked by validateSubmission.
 */
export function validateFieldValue(field, value) {
  if (!field || typeof field !== 'object') return { ok: false, value: null, error: '알 수 없는 필드입니다.' };
  if (isEmpty(value) || (field.type === 'daterange' && isPlainObject(value) && isEmpty(value.start) && isEmpty(value.end))) {
    return { ok: true, value: null };
  }
  const fail = error => ({ ok: false, value: null, error });
  switch (field.type) {
    case 'text':
    case 'textarea': {
      if (typeof value !== 'string') return fail('글자로 입력하세요.');
      if (field.type === 'text' && /[\r\n]/.test(value)) return fail('한 줄로 입력하세요.');
      const limit = field.maxLength ?? DEFAULT_MAX_LENGTH[field.type];
      if (chars(value) > limit) return fail(`${limit}자 이하로 입력하세요.`);
      return { ok: true, value };
    }
    case 'number': {
      let number = value;
      if (typeof value === 'string' && /^\s*-?\d+(?:\.\d+)?\s*$/.test(value)) number = Number(value);
      if (typeof number !== 'number' || !Number.isFinite(number)) return fail('숫자를 입력하세요.');
      if (typeof field.min === 'number' && number < field.min) return fail(`${field.min} 이상으로 입력하세요.`);
      if (typeof field.max === 'number' && number > field.max) return fail(`${field.max} 이하로 입력하세요.`);
      return { ok: true, value: number };
    }
    case 'date': {
      const date = parseDate(value);
      if (!date) return fail('날짜를 YYYY-MM-DD 형식으로 입력하세요.');
      const bound = checkDateBounds(field, date);
      return bound ? fail(bound) : { ok: true, value: date };
    }
    case 'daterange': {
      if (!isPlainObject(value) || Object.keys(value).some(key => key !== 'start' && key !== 'end')) return fail('시작일과 종료일을 입력하세요.');
      const start = parseDate(value.start);
      const end = parseDate(value.end);
      if (!start || !end) return fail('시작일과 종료일을 YYYY-MM-DD 형식으로 모두 입력하세요.');
      if (start > end) return fail('종료일은 시작일과 같거나 뒤여야 합니다.');
      const bound = checkDateBounds(field, start) || checkDateBounds(field, end);
      return bound ? fail(bound) : { ok: true, value: { start, end } };
    }
    case 'select':
    case 'radio': {
      if (typeof value !== 'string' || !(field.options || []).includes(value)) return fail('선택지에 있는 값을 고르세요.');
      return { ok: true, value };
    }
    case 'multiselect': {
      if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !(field.options || []).includes(item))) return fail('선택지에 있는 값만 고르세요.');
      if (new Set(value).size !== value.length) return fail('같은 값을 두 번 고를 수 없습니다.');
      // Keep the definition order so equal selections compare equal.
      return { ok: true, value: field.options.filter(option => value.includes(option)) };
    }
    case 'checkbox': {
      if (typeof value !== 'boolean') return fail('예 또는 아니오로 선택하세요.');
      return { ok: true, value };
    }
    default:
      return fail('지원하지 않는 필드 형식입니다.');
  }
}

// ---------------------------------------------------------------------------
// Spec parsing

function rejectYamlFeatures(doc, errors) {
  visit(doc, {
    Alias() { errors.push({ path: '', message: 'YAML 별칭(*)은 사용할 수 없습니다.' }); return visit.BREAK; },
    Node(_, node) {
      if (node.anchor) errors.push({ path: '', message: `YAML 앵커(&${node.anchor})는 사용할 수 없습니다.` });
      if (node.tag) errors.push({ path: '', message: `YAML 태그(${node.tag})는 사용할 수 없습니다. 값은 따옴표로 감싸세요.` });
    },
  });
}

function checkId(value, path, errors, what) {
  if (typeof value !== 'string' || !FORM_LIMITS.idRe.test(value)) {
    errors.push({ path, message: `${what}는 영문 소문자로 시작하고 영문 소문자·숫자·_·-만 쓴 64자 이하여야 합니다.` });
    return false;
  }
  if (RESERVED.has(value)) {
    errors.push({ path, message: `${what} '${value}'는 예약어라 쓸 수 없습니다.` });
    return false;
  }
  return true;
}

function checkText(value, path, errors, label, { min = 1, max = 200 } = {}) {
  if (typeof value !== 'string' || chars(value.trim()) < min || chars(value) > max) {
    errors.push({ path, message: `${label}은(는) ${min}~${max}자 문자열이어야 합니다.` });
    return false;
  }
  if (/[\r\n]/.test(value)) {
    errors.push({ path, message: `${label}은(는) 한 줄이어야 합니다.` });
    return false;
  }
  return true;
}

function checkBoolean(raw, key, path, errors) {
  if (raw[key] === undefined) return false;
  if (typeof raw[key] !== 'boolean') {
    errors.push({ path: `${path}.${key}`, message: `${key}는 true 또는 false여야 합니다.` });
    return false;
  }
  return raw[key];
}

function parseField(raw, path, errors) {
  if (!isPlainObject(raw)) {
    errors.push({ path, message: '필드는 키-값 목록이어야 합니다.' });
    return null;
  }
  const before = errors.length;
  for (const key of Object.keys(raw)) if (!FIELD_KEYS.has(key)) errors.push({ path: `${path}.${key}`, message: `알 수 없는 필드 키 '${key}'입니다.` });
  checkId(raw.id, `${path}.id`, errors, '필드 id');
  const type = raw.type;
  if (DEFERRED_TYPES.has(type)) {
    errors.push({ path: `${path}.type`, message: `'${type}' 필드는 2차 지원 예정입니다. 지금은 사용할 수 없습니다.` });
    return null;
  }
  if (!FIELD_TYPES.includes(type)) {
    errors.push({ path: `${path}.type`, message: `필드 type은 ${FIELD_TYPES.join(', ')} 중 하나여야 합니다.` });
    return null;
  }
  checkText(raw.label, `${path}.label`, errors, 'label');
  const field = { id: raw.id, type, label: raw.label };

  if (OPTION_TYPES.has(type)) {
    const options = raw.options;
    if (!Array.isArray(options) || options.length < 1) {
      errors.push({ path: `${path}.options`, message: `${type} 필드에는 선택지(options) 목록이 필요합니다.` });
    } else if (options.length > FORM_LIMITS.options) {
      errors.push({ path: `${path}.options`, message: `선택지는 ${FORM_LIMITS.options}개 이하여야 합니다.` });
    } else {
      options.forEach((option, i) => {
        if (typeof option !== 'string') errors.push({ path: `${path}.options[${i}]`, message: '선택지는 문자열이어야 합니다. 숫자·날짜도 따옴표로 감싸세요.' });
        else checkText(option, `${path}.options[${i}]`, errors, '선택지');
      });
      if (new Set(options).size !== options.length) errors.push({ path: `${path}.options`, message: '선택지가 중복되었습니다.' });
      field.options = options.slice();
    }
  } else if (raw.options !== undefined) {
    errors.push({ path: `${path}.options`, message: `${type} 필드에는 options를 쓸 수 없습니다.` });
  }

  field.readonly = checkBoolean(raw, 'readonly', path, errors) === true;
  field.required = checkBoolean(raw, 'required', path, errors) === true;
  field.sensitive = checkBoolean(raw, 'sensitive', path, errors) === true;

  if (raw.maxLength !== undefined) {
    if (!TEXT_TYPES.has(type)) errors.push({ path: `${path}.maxLength`, message: 'maxLength는 text·textarea 필드에만 쓸 수 있습니다.' });
    else if (!Number.isInteger(raw.maxLength) || raw.maxLength < 1 || raw.maxLength > MAX_LENGTH_CAP) errors.push({ path: `${path}.maxLength`, message: `maxLength는 1~${MAX_LENGTH_CAP} 사이 정수여야 합니다.` });
    else field.maxLength = raw.maxLength;
  }
  for (const key of ['min', 'max']) {
    if (raw[key] === undefined) continue;
    if (!RANGE_TYPES.has(type)) errors.push({ path: `${path}.${key}`, message: `${key}는 number·date·daterange 필드에만 쓸 수 있습니다.` });
    else if (type === 'number' ? (typeof raw[key] !== 'number' || !Number.isFinite(raw[key])) : !parseDate(raw[key])) {
      errors.push({ path: `${path}.${key}`, message: type === 'number' ? `${key}는 숫자여야 합니다.` : `${key}는 따옴표로 감싼 YYYY-MM-DD 날짜여야 합니다.` });
    } else field[key] = raw[key];
  }
  if (field.min !== undefined && field.max !== undefined && field.min > field.max) errors.push({ path: `${path}.min`, message: 'min은 max보다 클 수 없습니다.' });
  if (raw.placeholder !== undefined && checkText(raw.placeholder, `${path}.placeholder`, errors, 'placeholder', { min: 0 })) field.placeholder = raw.placeholder;

  if (raw.evidence !== undefined) {
    if (typeof raw.evidence !== 'string' || !EVIDENCE_RE.test(raw.evidence)) errors.push({ path: `${path}.evidence`, message: 'evidence는 값을 확인한 도구 이름이어야 합니다(예: get_user_profile).' });
    else field.evidence = raw.evidence;
  }
  if (raw.value !== undefined && raw.value !== null) {
    if (raw.evidence === undefined) errors.push({ path: `${path}.evidence`, message: 'value를 넣었으면 그 값을 확인한 도구 이름을 evidence에 적어야 합니다.' });
    if (errors.length === before) {
      const checked = validateFieldValue(field, raw.value);
      if (!checked.ok) errors.push({ path: `${path}.value`, message: `사전값이 올바르지 않습니다: ${checked.error}` });
      else if (checked.value !== null) field.value = checked.value;
    }
  }
  return errors.length === before ? field : null;
}

/** Parses one form fence body. */
export function parseFormSpec(body) {
  const text = String(body ?? '');
  const errors = [];
  if (utf8Bytes(text) > FORM_LIMITS.fenceBytes) return { ok: false, errors: [{ path: '', message: `form 펜스는 ${FORM_LIMITS.fenceBytes}바이트 이하여야 합니다.` }] };
  let doc;
  try {
    doc = parseDocument(text, YAML_OPTIONS);
  } catch (error) {
    return { ok: false, errors: [{ path: '', message: `YAML을 해석할 수 없습니다: ${error.message}` }] };
  }
  for (const issue of [...doc.errors, ...doc.warnings]) {
    const message = issue.code === 'DUPLICATE_KEY' ? '같은 키가 두 번 나왔습니다.' : `YAML 문법 오류(${issue.code})입니다. 들여쓰기와 따옴표를 확인하세요.`;
    errors.push({ path: '', message });
  }
  rejectYamlFeatures(doc, errors);
  if (errors.length) return { ok: false, errors };
  let raw;
  try {
    raw = doc.toJS({ maxAliasCount: 0 });
  } catch (error) {
    return { ok: false, errors: [{ path: '', message: 'YAML 값을 읽을 수 없습니다.' }] };
  }
  if (!isPlainObject(raw)) return { ok: false, errors: [{ path: '', message: 'form 펜스는 id·fields 등을 가진 키-값 목록이어야 합니다.' }] };

  for (const key of Object.keys(raw)) if (!TOP_KEYS.has(key)) errors.push({ path: key, message: `알 수 없는 키 '${key}'입니다. 허용 키: ${[...TOP_KEYS].join(', ')}` });
  checkId(raw.id, 'id', errors, '폼 id');
  const spec = { id: raw.id };
  if (raw.title !== undefined && checkText(raw.title, 'title', errors, 'title')) spec.title = raw.title;
  if (raw.action !== undefined) {
    if (typeof raw.action !== 'string' || !ACTION_RE.test(raw.action)) errors.push({ path: 'action', message: 'action은 등록된 폼 액션 이름이어야 합니다(예: leave.request).' });
    else spec.action = raw.action;
  }
  spec.submit = DEFAULT_SUBMIT_LABEL;
  if (raw.submit !== undefined && checkText(raw.submit, 'submit', errors, 'submit', { max: 40 })) spec.submit = raw.submit;
  if (raw.supersedes !== undefined && checkId(raw.supersedes, 'supersedes', errors, 'supersedes')) {
    if (raw.supersedes === raw.id) errors.push({ path: 'supersedes', message: 'supersedes에는 다른 폼 id를 적어야 합니다.' });
    else spec.supersedes = raw.supersedes;
  }

  const fields = raw.fields;
  if (!Array.isArray(fields) || fields.length < 1) {
    errors.push({ path: 'fields', message: 'fields에 필드를 1개 이상 적어야 합니다.' });
  } else if (fields.length > FORM_LIMITS.fields) {
    errors.push({ path: 'fields', message: `필드는 폼당 ${FORM_LIMITS.fields}개 이하여야 합니다.` });
  } else {
    const seen = new Set();
    spec.fields = [];
    fields.forEach((rawField, i) => {
      const field = parseField(rawField, `fields[${i}]`, errors);
      if (!field) return;
      if (seen.has(field.id)) errors.push({ path: `fields[${i}].id`, message: `필드 id '${field.id}'가 중복되었습니다.` });
      seen.add(field.id);
      spec.fields.push(field);
    });
  }
  return errors.length ? { ok: false, errors } : { ok: true, spec };
}

// ---------------------------------------------------------------------------
// Document-level helpers

/**
 * Replaces every form fence with a placeholder fence of the same line count so
 * vendor preprocessing never sees the raw spec. The first body line becomes
 * `@form:<index>` (see FORM_PLACEHOLDER_RE); other body lines are blank. A fence
 * without body lines gets the index in its info string (FORM_INFO_PLACEHOLDER_RE).
 * fences[i] carries `errors` ([] when specs[i] is a valid spec, else specs[i] = null).
 */
export function maskFormFences(markdown) {
  const source = String(markdown ?? '');
  const lines = splitLines(source);
  const fences = findFormFences(source);
  const specs = [];
  const out = lines.slice();
  for (const fence of fences) {
    let result = fence.closed ? parseFormSpec(fence.body) : { ok: false, errors: [{ path: '', message: '닫히지 않은 form 펜스입니다.' }] };
    specs.push(result.ok ? result.spec : null);
    fence.errors = result.ok ? [] : result.errors;
    const open = openingFence(lines[fence.startLine - 1]);
    const marker = open.char.repeat(open.length);
    const cr = line => (line.endsWith('\r') ? '\r' : '');
    // No body line (```form directly followed by its closing fence): keep the index in the info string.
    const emptyBody = fence.bodyStartLine > fence.bodyEndLine;
    out[fence.startLine - 1] = `${marker}form${emptyBody ? ` @form:${fence.index}` : ''}${cr(lines[fence.startLine - 1])}`;
    for (let n = fence.bodyStartLine; n <= fence.bodyEndLine; n++) {
      out[n - 1] = (n === fence.bodyStartLine ? `@form:${fence.index}` : '') + cr(lines[n - 1]);
    }
    if (fence.closed) out[fence.endLine - 1] = marker + cr(lines[fence.endLine - 1]);
  }
  return { masked: out.join('\n'), fences, specs };
}

/** Validates every form in a document (completion review / widget store). */
export function validateDocumentForms(markdown) {
  const fences = findFormFences(markdown);
  const specs = [];
  const errors = [];
  if (fences.length > FORM_LIMITS.formsPerDoc) errors.push(`한 문서의 폼은 ${FORM_LIMITS.formsPerDoc}개 이하여야 합니다(현재 ${fences.length}개).`);
  const ids = new Map();
  for (const fence of fences) {
    const where = `form 펜스 ${fence.index + 1}(${fence.startLine}행)`;
    if (!fence.closed) {
      errors.push(`${where}가 닫히지 않았습니다. 같은 길이의 \`\`\`로 닫으세요.`);
      continue;
    }
    const result = parseFormSpec(fence.body);
    if (!result.ok) {
      for (const error of result.errors) errors.push(`${where}${error.path ? ` ${error.path}` : ''}: ${error.message}`);
      continue;
    }
    if (ids.has(result.spec.id)) {
      errors.push(`${where}: 폼 id '${result.spec.id}'가 문서 안에서 중복되었습니다(${ids.get(result.spec.id)}행). 폼마다 다른 id를 쓰세요.`);
      continue;
    }
    ids.set(result.spec.id, fence.startLine);
    specs.push({ index: fence.index, spec: result.spec, startLine: fence.startLine, endLine: fence.endLine });
  }
  return { specs, errors };
}

/**
 * Server-side submission check: unknown fields, readonly changes, type/option
 * and required values. Readonly fields always take the agent value.
 */
export function validateSubmission(spec, values, { agentValues = {} } = {}) {
  const errors = {};
  const out = {};
  const input = isPlainObject(values) ? values : {};
  if (!isPlainObject(values) && values !== undefined && values !== null) errors._form = '제출 값 형식이 올바르지 않습니다.';
  const fields = spec?.fields || [];
  const known = new Set(fields.map(field => field.id));
  for (const key of Object.keys(input)) if (!known.has(key)) errors[key] = '정의에 없는 필드입니다.';
  for (const field of fields) {
    const agentValue = Object.prototype.hasOwnProperty.call(agentValues, field.id) ? agentValues[field.id] : field.value;
    if (field.readonly) {
      const expected = validateFieldValue(field, agentValue);
      const fixed = expected.ok ? expected.value : null;
      if (Object.prototype.hasOwnProperty.call(input, field.id)) {
        const given = validateFieldValue(field, input[field.id]);
        if (!given.ok || canonical(given.value) !== canonical(fixed)) {
          errors[field.id] = '읽기 전용 필드는 바꿀 수 없습니다.';
          continue;
        }
      }
      out[field.id] = fixed;
      if (field.required && fixed === null) errors[field.id] = '필수 항목입니다.';
      continue;
    }
    const checked = validateFieldValue(field, input[field.id]);
    if (!checked.ok) { errors[field.id] = checked.error; continue; }
    if (field.required && checked.value === null) { errors[field.id] = '필수 항목입니다.'; continue; }
    out[field.id] = checked.value;
  }
  return { ok: Object.keys(errors).length === 0, values: out, errors };
}

/** One-line display text of a field value ('' when empty). */
export function formatFieldValue(field, value) {
  if (isEmpty(value)) return '';
  let text;
  if (field?.type === 'daterange' && isPlainObject(value)) {
    text = value.start === value.end ? String(value.start ?? '') : `${value.start ?? ''} ~ ${value.end ?? ''}`;
  } else if (field?.type === 'checkbox' || typeof value === 'boolean') {
    text = value ? '예' : '아니오';
  } else if (Array.isArray(value)) {
    text = value.map(String).join(', ');
  } else if (isPlainObject(value)) {
    text = JSON.stringify(value);
  } else {
    text = String(value);
  }
  return text.replace(/\s*[\r\n]+\s*/g, ' ').trim();
}

/** Plain text of a submission, labelled by the spec (used for chat/text logs). */
export function submittedValuesText(spec, values, { excludeSensitive = false } = {}) {
  const input = isPlainObject(values) ? values : {};
  const lines = [`[${(spec?.title || spec?.id || '폼').replace(/[\r\n]+/g, ' ')} 제출]`];
  const fields = spec?.fields?.length ? spec.fields : Object.keys(input).map(id => ({ id, type: 'text', label: id }));
  for (const field of fields) {
    if (excludeSensitive && field.sensitive) continue;
    const text = formatFieldValue(field, input[field.id]);
    lines.push(`- ${field.label || field.id}: ${text || '(입력 없음)'}`);
  }
  return lines.join('\n');
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isPlainObject(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value ?? null);
}

/** Stable hash of a normalized spec (FNV-1a 64-bit over canonical JSON). */
export function formDefinitionHash(spec) {
  const bytes = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(canonical(spec)) : [...unescape(encodeURIComponent(canonical(spec)))].map(c => c.charCodeAt(0));
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (const byte of bytes) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * prime);
  return `fnv1a64:${hash.toString(16).padStart(16, '0')}`;
}

// ---------------------------------------------------------------------------
// Bindings (A21)

const BINDING_RE = /\{\{form\.([a-z][a-z0-9_-]{0,63})\.([a-z][a-z0-9_-]{0,63})\}\}/g;
// Backslash-escape Markdown/SmartMD punctuation so a submitted value renders as text.
// `:` and `>` are always escaped (`:::` callouts, blockquotes); a leading block
// marker (`-`, `+`, `=`, `1.`/`1)`) is escaped too, in case the value starts a line.
const escapeInline = text => text.replace(/[\\`*_[\]<>|~{}#!:]/g, '\\$&')
  .replace(/^(\s*)([-+=])/, '$1\\$2')
  .replace(/^(\s*\d+)([.)])/, '$1\\$2');

function replaceOutsideCodeSpans(line, replace) {
  let out = '';
  let i = 0;
  while (i < line.length) {
    const tick = line.indexOf('`', i);
    if (tick < 0) { out += line.slice(i).replace(BINDING_RE, replace); break; }
    out += line.slice(i, tick).replace(BINDING_RE, replace);
    let run = tick;
    while (line[run] === '`') run++;
    const end = closingRun(line, run, run - tick);
    if (end < 0) { out += line.slice(tick, run); i = run; continue; }
    out += line.slice(tick, end + (run - tick));
    i = end + (run - tick);
  }
  return out;
}

// Only a backtick run of exactly the opening length closes an inline code span.
function closingRun(line, from, length) {
  let i = from;
  while (i < line.length) {
    const tick = line.indexOf('`', i);
    if (tick < 0) return -1;
    let run = tick;
    while (line[run] === '`') run++;
    if (run - tick === length) return tick;
    i = run;
  }
  return -1;
}

/**
 * Replaces `{{form.<id>.<field>}}` outside form fences, other code fences and
 * inline code spans. valueOf(formId, fieldId) returns display text or null
 * ('(미제출)'). Newlines in values become spaces so the line count is kept.
 * Any other `{{…}}` stays as written.
 */
export function resolveFormBindings(markdown, valueOf) {
  const source = String(markdown ?? '');
  if (!source.includes('{{form.')) return source;
  const lines = splitLines(source);
  const inFence = new Array(lines.length).fill(false);
  for (const fence of scanFences(lines)) for (let k = fence.start; k <= fence.end; k++) inFence[k] = true;
  const replace = (_, formId, fieldId) => {
    let value = null;
    try { value = typeof valueOf === 'function' ? valueOf(formId, fieldId) : null; } catch { value = null; }
    if (value === null || value === undefined) return UNSUBMITTED_TEXT;
    return escapeInline(String(value).replace(/\s*[\r\n]+\s*/g, ' '));
  };
  return lines.map((line, k) => (inFence[k] || !line.includes('{{form.') ? line : replaceOutsideCodeSpans(line, replace))).join('\n');
}
