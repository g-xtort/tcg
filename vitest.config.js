// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  // 作業用の別チェックアウトにあるテストを混ぜず、このリポジトリを検証する。
  test: {
    include: ['tests/unit/**/*.test.js'],
    exclude: [...configDefaults.exclude, '.claude/**'],
  },
});
