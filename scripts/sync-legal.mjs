// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// 配信するライセンス文書をリポジトリの原本と同期する。
import { copyFileSync, mkdirSync } from 'node:fs';

const root = new URL('../', import.meta.url);
mkdirSync(new URL('public/legal/', root), { recursive: true });
for (const name of ['COPYING', 'COPYING.LESSER', 'THIRD_PARTY_NOTICES.md']) {
  const target = name === 'THIRD_PARTY_NOTICES.md' ? 'THIRD_PARTY_NOTICES.txt' : `${name}.txt`;
  copyFileSync(new URL(name, root), new URL(`public/legal/${target}`, root));
  console.log(`[sync-legal] ${name} -> public/legal/${target}`);
}
