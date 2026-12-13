// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// Cloudflare Workers エントリポイント。/api/* のみ Worker で処理し、それ以外は静的資産（Workers Static Assets）。
import { checkCsrf } from './lib/auth';
import { Env } from './lib/db';
import { HttpError, errorResponse } from './lib/http';
import { Router } from './router';
import { registerAdmin } from './routes/admin';
import { registerBackup } from './routes/backup';
import { registerCommon } from './routes/common';
import { registerPlayer } from './routes/player';
import { registerRounds } from './routes/rounds';

import { registerTimer } from './routes/timer';
import { registerSeries } from './routes/series';
import { registerApplications } from './routes/applications';

const router = new Router();
registerTimer(router);
registerSeries(router);
registerApplications(router);
registerCommon(router);
registerAdmin(router);
registerRounds(router);
registerBackup(router);
registerPlayer(router);

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) {
      return env.ASSETS.fetch(request);
    }
    try {
      checkCsrf(request);
      const found = router.match(request.method, url.pathname);
      if (found === null) throw new HttpError(404, 'not_found', 'APIが見つかりません');
      if (found === 'method') throw new HttpError(405, 'method_not_allowed', '許可されていないメソッドです');
      return await found.handler({ request, env, url, params: found.params });
    } catch (err) {
      return errorResponse(err);
    }
  },
} satisfies ExportedHandler<Env>;

