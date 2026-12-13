// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// wrangler dev（ローカル D1 / Miniflare）を専用の永続化ディレクトリで起動し、API を実際に叩いて検証する。
import { spawn, execSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const PORT = Number(process.env.E2E_PORT ?? 8799);
export const SECRETS = { APP_SECRET: 'e2e-app-secret-0123456789abcdef', ADMIN_SETUP_TOKEN: 'e2e-setup-token' };

export default async function setup({ provide }) {
  const dir = join('tests', 'e2e', '.tmp', `state-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  execSync(`npx wrangler d1 migrations apply DB --local --persist-to "${dir}"`, { stdio: 'pipe' });
  const args = ['wrangler', 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', dir, '--show-interactive-dev-session=false',
    ...Object.entries(SECRETS).flatMap(([k, v]) => ['--var', `${k}:${v}`])];
  const proc = spawn('npx', args, { shell: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1', NO_COLOR: '1' } });
  let log = '';
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`wrangler dev did not start:\n${log}`)), 120000);
    const onData = (d) => {
      log += d.toString();
      if (/Ready on/i.test(log)) { clearTimeout(timer); resolve(); }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('exit', (code) => { clearTimeout(timer); reject(new Error(`wrangler dev exited (${code}):\n${log}`)); });
  });
  provide('baseUrl', `http://127.0.0.1:${PORT}`);
  provide('setupToken', SECRETS.ADMIN_SETUP_TOKEN);
  return async () => {
    if (process.platform === 'win32') {
      try { execSync(`taskkill /pid ${proc.pid} /T /F`, { stdio: 'ignore' }); } catch { /* already exited */ }
    } else {
      proc.kill('SIGTERM');
    }
    await new Promise((r) => setTimeout(r, 500));
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* locked on Windows */ }
  };
}
