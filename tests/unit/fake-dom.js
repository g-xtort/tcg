// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// Node上で画面モジュールを動かすための最小限のDOM。
import { vi } from 'vitest';

export function stubDom() {
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.events = {}; this.style = {}; this.dataset = {}; }
    setAttribute() {}
    addEventListener(name, fn) { this.events[name] = fn; }
    appendChild(child) { this.children.push(child); }
    append(...children) { this.children.push(...children); }
    set textContent(value) { this.children = [value]; }
    get textContent() { return this.text(); }
    replaceChildren(...children) { this.children = children; }
    text() { return this.children.map(c => c instanceof Element ? c.text() : c).join(''); }
    find(text, event) {
      if (this.text() === text && this.events[event]) return this;
      for (const child of this.children) if (child instanceof Element) { const found = child.find(text, event); if (found) return found; }
    }
  }
  const root = new Element('main');
  vi.stubGlobal('Node', Element);
  vi.stubGlobal('document', { getElementById: () => root, createElement: tag => new Element(tag), createTextNode: String, visibilityState: 'visible', addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} });
  return root;
}
