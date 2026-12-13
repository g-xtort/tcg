// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// node_modules からブラウザ用ライブラリを public/vendor へ複製する（CDN非依存）
import { copyFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const items = [
  ['node_modules/qrcode-generator/dist/qrcode.mjs', 'public/vendor/qrcode.mjs'],
];
mkdirSync(join(root, 'public/vendor'), { recursive: true });
for (const [from, to] of items) {
  const src = join(root, from);
  if (!existsSync(src)) { console.warn(`[copy-vendor] skip (not found): ${from}`); continue; }
  copyFileSync(src, join(root, to));
  console.log(`[copy-vendor] ${from} -> ${to}`);
}
