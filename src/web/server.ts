import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from '../db/index.ts';
import { logger } from '../lib/logger.ts';
import { setSolEurRate } from '../lib/money.ts';
import * as jupiter from '../providers/jupiter.ts';
import { buildState, positionDetail } from './state.ts';

const log = logger('web');
const here = dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.WEB_PORT ?? 8787);

/**
 * Bewust alleen op localhost. Deze pagina toont je portefeuille en strategie;
 * dat hoeft niet op je wifi-netwerk beschikbaar te zijn. Wil je hem van buiten
 * bereiken, zet er dan een reverse proxy met authenticatie voor.
 */
const HOST = process.env.WEB_HOST ?? '127.0.0.1';

/** De koers verandert langzaam genoeg om te cachen; elke request opnieuw quoten is zonde. */
let rateFetchedAt = 0;
async function refreshRate(): Promise<void> {
  if (Date.now() - rateFetchedAt < 60_000) return;
  const rate = await jupiter.solPriceEur();
  if (rate) {
    setSolEurRate(rate);
    rateFetchedAt = Date.now();
  }
}

function send(res: Parameters<Parameters<typeof createServer>[0]>[1], status: number, body: string, type: string): void {
  res.writeHead(status, {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(body);
}

export async function startServer(): Promise<void> {
  migrate();
  await refreshRate();

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

    try {
      if (url.pathname === '/' || url.pathname === '/index.html') {
        // Bij elke paginalaad opnieuw van schijf: zo hoef je de server niet te
        // herstarten als je aan de opmaak sleutelt.
        send(res, 200, readFileSync(resolve(here, 'app.html'), 'utf8'), 'text/html; charset=utf-8');
        return;
      }

      if (url.pathname === '/api/state') {
        await refreshRate();
        send(res, 200, JSON.stringify(buildState()), 'application/json; charset=utf-8');
        return;
      }

      if (url.pathname.startsWith('/api/position/')) {
        const id = Number(url.pathname.split('/').pop());
        const detail = Number.isFinite(id) ? positionDetail(id) : null;
        if (!detail) {
          send(res, 404, JSON.stringify({ error: 'Positie niet gevonden' }), 'application/json');
          return;
        }
        send(res, 200, JSON.stringify(detail), 'application/json; charset=utf-8');
        return;
      }

      send(res, 404, 'Niet gevonden', 'text/plain; charset=utf-8');
    } catch (err) {
      log.error('request mislukt', (err as Error).message);
      send(res, 500, JSON.stringify({ error: (err as Error).message }), 'application/json');
    }
  });

  server.listen(PORT, HOST, () => {
    log.info(`Dashboard draait op http://${HOST}:${PORT}`);
    log.info('Alleen-lezen: de webapp toont wat de scanner in de database zet.');
  });

  process.on('SIGINT', () => {
    log.info('Server stoppen...');
    server.close(() => process.exit(0));
  });
}
