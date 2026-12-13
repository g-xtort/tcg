// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// 共通UI部品（DOM組立・ダイアログ・トースト・書式）。innerHTML に利用者入力を入れないこと。

/** 要素を作る。attrs の on* はイベント、class/className は class、それ以外は属性。children は文字列・Node・配列。 */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class' || k === 'className') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else if (k === 'disabled') el.disabled = !!v;
    else if (k === 'selected') el.selected = !!v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else if (c instanceof Node) el.appendChild(c);
    else el.appendChild(document.createTextNode(String(c)));
  }
}

export function mount(target, ...children) {
  target.replaceChildren();
  append(target, children);
}

export function badge(text, kind = '') {
  return h('span', { class: `badge ${kind}` }, text);
}

let toastArea;
export function toast(message, { error = false, ms = 3500 } = {}) {
  if (!toastArea) {
    toastArea = h('div', { class: 'toast-area', role: 'status', 'aria-live': 'polite' });
    document.body.appendChild(toastArea);
  }
  const t = h('div', { class: `toast${error ? ' error' : ''}` }, message);
  toastArea.appendChild(t);
  setTimeout(() => t.remove(), error ? ms * 2 : ms);
}

/**
 * モーダルダイアログ。buttons: [{label, value, primary, danger}]。form 内の入力値は onSubmit で検証できる。
 * 戻り値は押したボタンの value（キャンセル・Escは null）。
 */
export function dialog({ title, body, buttons = [{ label: 'OK', value: true, primary: true }], onSubmit }) {
  return new Promise((resolve) => {
    const dlg = h('dialog', { 'aria-label': title });
    const form = h('form', { method: 'dialog' });
    const errorBox = h('div', { class: 'notice danger', hidden: true, role: 'alert' });
    const finish = (v) => { dlg.close(); dlg.remove(); resolve(v); };
    const actions = h('div', { class: 'dlg-actions' },
      h('button', { type: 'button', onclick: () => finish(null) }, 'キャンセル'),
      buttons.map((b) => h('button', {
        type: 'button',
        class: b.primary ? 'primary' : b.danger ? 'danger' : '',
        onclick: async (ev) => {
          errorBox.hidden = true;
          if (onSubmit && b.value !== null) {
            const btn = ev.currentTarget;
            btn.disabled = true;
            try {
              const r = await onSubmit(b.value, form);
              if (r === false) return;
              finish(r === undefined ? b.value : r);
            } catch (e) {
              errorBox.textContent = e.message ?? String(e);
              errorBox.hidden = false;
            } finally {
              btn.disabled = false;
            }
            return;
          }
          finish(b.value);
        },
      }, b.label)),
    );
    form.append(h('div', { class: 'dlg-body' }, h('h2', {}, title), errorBox, body), actions);
    dlg.append(form);
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(null); });
    document.body.appendChild(dlg);
    dlg.showModal();
    const first = dlg.querySelector('input, select, textarea');
    if (first) first.focus();
  });
}

export async function confirmDialog(title, message, { okLabel = '実行', danger = false } = {}) {
  const v = await dialog({
    title,
    body: h('div', {}, ...(Array.isArray(message) ? message : [h('p', {}, message)])),
    buttons: [{ label: okLabel, value: true, primary: !danger, danger }],
  });
  return v === true;
}

export async function promptDialog(title, label, { value = '', required = true, multiline = false, okLabel = 'OK', note } = {}) {
  const input = multiline ? h('textarea', {}, value) : h('input', { type: 'text', value });
  const v = await dialog({
    title,
    body: h('div', {}, note ? h('p', {}, note) : null, h('div', { class: 'field' }, h('label', {}, label), input)),
    buttons: [{ label: okLabel, value: 'ok', primary: true }],
    onSubmit: () => {
      if (required && !input.value.trim()) throw new Error(`${label}を入力してください`);
      return input.value.trim();
    },
  });
  return v;
}

export function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function fmtDateTime(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleString('ja-JP', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function downloadFile(filename, content, type = 'application/json') {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** CSV（Excel向けにBOM付きUTF-8）。数式インジェクション対策で先頭の =+-@ をエスケープ。 */
export function toCsv(rows) {
  const esc = (v) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '﻿' + rows.map((r) => r.map(esc).join(',')).join('\r\n');
}

export function errorMessage(e) {
  if (!e) return '';
  return e.message ?? String(e);
}
