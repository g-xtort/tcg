// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
export function timerState(timer, now = Date.now()) {
  const elapsed = timer.elapsed_ms + (timer.started_at ? Math.max(0, now - Date.parse(timer.started_at)) : 0);
  const main = timer.duration_seconds * 1000;
  const total = main + timer.extension_seconds * 1000;
  const phase = elapsed >= total ? 'ended' : elapsed >= main ? 'extension' : 'main';
  const remaining = Math.max(0, (phase === 'main' ? main : total) - elapsed);
  return { elapsed, phase, remainingSeconds: Math.ceil(remaining / 1000), running: !!timer.started_at };
}

export function formatRemaining(seconds) {
  return `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`;
}
