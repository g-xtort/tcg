// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/e2e/**/*.test.js'],
    globalSetup: ['tests/e2e/global-setup.js'],
    testTimeout: 60000,
    hookTimeout: 180000,
    fileParallelism: false,
    sequence: { concurrent: false },
  },
});
