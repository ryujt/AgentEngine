// Shared inert-anchor contract for the renderer and completion reviewer.
// General raw HTML remains literal; only a standalone, empty, id-only anchor
// may pass through the existing DOMPurify path.
const blocked = new Set(['constructor', 'prototype', 'window', 'document', 'location', 'top', 'self', 'parent', 'frames', 'name']);
export function getSafeEmptyAnchorId(line) {
  const match = String(line).match(/^\s*<a\s+id\s*=\s*(["'])([a-z][a-z0-9_-]{0,127})\1\s*>\s*<\/a>\s*$/i);
  return match && !blocked.has(match[2].toLowerCase()) ? match[2] : null;
}
export function isSafeEmptyAnchor(line) {
  return getSafeEmptyAnchorId(line) !== null;
}
