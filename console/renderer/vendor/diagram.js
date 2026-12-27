import JobFlowToSVG from './jobflow.js';
import LayoutToHTML from './layout.js';
import { navigationToMermaid } from './navigation.js';
import { stateToMermaid } from './state.js';

function createCopyButton(text) {
  const button = document.createElement('button');
  button.className = 'copy-button';
  button.textContent = 'Copy';
  button.addEventListener('click', () => {
    navigator.clipboard.writeText(text).then(() => {
      button.textContent = 'Copied!';
      setTimeout(() => { button.textContent = 'Copy'; }, 2000);
    });
  });
  return button;
}

export function processMermaidDiagram(codeElement) {
  const mermaidDiv = document.createElement('div');
  mermaidDiv.classList.add('mermaid', 'my-6');
  mermaidDiv.textContent = codeElement.textContent;
  const copyButton = createCopyButton(codeElement.textContent);
  const container = document.createElement('div');
  container.className = 'copy-wrapper relative w-full';
  container.appendChild(mermaidDiv);
  container.appendChild(copyButton);
  codeElement.parentNode.replaceChild(container, codeElement);
}

export function processJobFlowDiagram(codeElement) {
  const jobFlowDiv = document.createElement('div');
  jobFlowDiv.classList.add('jobflow-diagram', 'my-6');
  const svg = JobFlowToSVG.generateSVG(codeElement.textContent);
  const viewBox = svg.match(/viewBox="([^"]+)"/)?.[1];
  const modifiedSvg = viewBox
    ? svg.replace(/<svg[^>]*>/, `<svg viewBox="${viewBox}" class="w-full">`)
    : svg;
  jobFlowDiv.innerHTML = modifiedSvg;
  const copyButton = createCopyButton(codeElement.textContent);
  const container = document.createElement('div');
  container.className = 'copy-wrapper relative w-full';
  container.appendChild(jobFlowDiv);
  container.appendChild(copyButton);
  codeElement.parentNode.replaceChild(container, codeElement);
}

export function processNavigationDiagram(codeElement) {
  const navInput = codeElement.textContent;
  const mermaidCode = navigationToMermaid(navInput);
  const navDiv = document.createElement('div');
  navDiv.classList.add('navigation-diagram', 'mermaid', 'my-6');
  navDiv.textContent = mermaidCode;
  const copyButton = createCopyButton(navInput);
  const container = document.createElement('div');
  container.className = 'copy-wrapper relative w-full';
  container.appendChild(navDiv);
  container.appendChild(copyButton);
  codeElement.parentNode.replaceChild(container, codeElement);
}

export function processStateDiagram(codeElement) {
  const stateInput = codeElement.textContent;
  const mermaidCode = stateToMermaid(stateInput);
  const stateDiv = document.createElement('div');
  stateDiv.classList.add('state-diagram', 'mermaid', 'my-6');
  stateDiv.textContent = mermaidCode;
  const copyButton = createCopyButton(stateInput);
  const container = document.createElement('div');
  container.className = 'copy-wrapper relative w-full';
  container.appendChild(stateDiv);
  container.appendChild(copyButton);
  codeElement.parentNode.replaceChild(container, codeElement);
}

export function processLayoutDiagram(codeElement) {
  if (!document.getElementById('layout-styles')) {
    const styleEl = document.createElement('style');
    styleEl.id = 'layout-styles';
    styleEl.textContent = LayoutToHTML.generateStyle();
    document.head.appendChild(styleEl);
  }
  const layoutDiv = document.createElement('div');
  layoutDiv.classList.add('layout-diagram', 'my-6');
  layoutDiv.innerHTML = LayoutToHTML.generateHTML(codeElement.textContent);
  const copyButton = createCopyButton(codeElement.textContent);
  const container = document.createElement('div');
  container.className = 'copy-wrapper relative w-full';
  container.appendChild(layoutDiv);
  container.appendChild(copyButton);
  codeElement.parentNode.replaceChild(container, codeElement);
}

function splitElementByLines(el) {
  const lines = [document.createDocumentFragment()];
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType === 3) {
      const parts = node.textContent.split('\n');
      parts.forEach((part, i) => {
        if (i > 0) lines.push(document.createDocumentFragment());
        if (part.length > 0) lines[lines.length - 1].appendChild(document.createTextNode(part));
      });
    } else if (node.nodeType === 1) {
      const subLines = splitElementByLines(node);
      subLines.forEach((subFrag, i) => {
        if (i > 0) lines.push(document.createDocumentFragment());
        if (subFrag.childNodes.length > 0) {
          const clone = node.cloneNode(false);
          clone.appendChild(subFrag);
          lines[lines.length - 1].appendChild(clone);
        }
      });
    }
  }
  return lines;
}

function addLineNumbers(codeElement) {
  const lines = splitElementByLines(codeElement);
  while (lines.length > 1 && lines[lines.length - 1].childNodes.length === 0) lines.pop();
  codeElement.innerHTML = '';
  codeElement.classList.add('hljs-with-lines');
  lines.forEach((frag, i) => {
    const lineEl = document.createElement('span');
    lineEl.className = 'hljs-line';
    const num = document.createElement('span');
    num.className = 'hljs-line-num';
    num.textContent = String(i + 1);
    const content = document.createElement('span');
    content.className = 'hljs-line-content';
    if (frag.childNodes.length === 0) content.appendChild(document.createTextNode(' '));
    else content.appendChild(frag);
    lineEl.appendChild(num);
    lineEl.appendChild(content);
    codeElement.appendChild(lineEl);
  });
}

export function processCodeBlock(codeElement, lang) {
  const hljs = window.hljs;
  const pre = codeElement.parentNode;
  const copyButton = createCopyButton(codeElement.textContent);
  const container = document.createElement('div');
  container.className = 'copy-wrapper relative w-full';
  pre.parentNode.replaceChild(container, pre);
  container.appendChild(pre);
  container.appendChild(copyButton);
  // 언어가 명시되고 등록된 경우에만 하이라이트한다.
  // 언어 미표기(``` 뒤 공백) 코드는 자동 탐지 없이 일반 텍스트로 처리한다.
  if (hljs && lang && hljs.getLanguage && hljs.getLanguage(lang)) {
    try { hljs.highlightElement(codeElement); } catch { /* ignore */ }
  }
  addLineNumbers(codeElement);
}

export function processDiagramsInBlock(blockElement) {
  const codeBlocks = blockElement.querySelectorAll('pre code');
  codeBlocks.forEach((block) => {
    const classes = Array.from(block.classList);
    const langClass = classes.find((c) => c.startsWith('language-'));
    const lang = langClass ? langClass.replace('language-', '').trim().toLowerCase() : '';
    if (lang === 'mermaid') processMermaidDiagram(block);
    else if (lang === 'jobflow') processJobFlowDiagram(block);
    else if (lang === 'navigation') processNavigationDiagram(block);
    else if (lang === 'state') processStateDiagram(block);
    else if (lang === 'layout') processLayoutDiagram(block);
    else processCodeBlock(block, lang);
  });
}

export function processAllCodeBlocks(container) {
  container.querySelectorAll('pre code').forEach((block) => {
    const classes = Array.from(block.classList);
    const langClass = classes.find((c) => c.startsWith('language-'));
    const lang = langClass ? langClass.replace('language-', '').trim().toLowerCase() : '';
    if (lang === 'mermaid') processMermaidDiagram(block);
    else if (lang === 'jobflow') processJobFlowDiagram(block);
    else if (lang === 'navigation') processNavigationDiagram(block);
    else if (lang === 'state') processStateDiagram(block);
    else if (lang === 'layout') processLayoutDiagram(block);
    else processCodeBlock(block, lang);
  });
}
