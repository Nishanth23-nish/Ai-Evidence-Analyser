import dotenv from 'dotenv';
import dns from 'dns';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { initDatabase } from './src/server/db';
import {
  assertSupabaseReady,
  getSupabaseStorageBucket,
  isSupabaseConfigured,
  isTransientNetworkError,
  SupabaseTransientNetworkError,
} from './src/server/supabase';
import { registerApiRoutes } from './src/server/routes';
import { ensureEvidenceVaultFilesOnDisk, provisionAdminFromEnv } from './src/server/seed';
import { closeWebSocketServer, setupWebSocketServer } from './src/server/ws';
import { stopDemoSimulationTimerOnShutdown } from './src/server/demoSimulation';

dotenv.config();

async function resolveSupabaseEnvFallback(): Promise<void> {
  const envUrl = (process.env.SUPABASE_URL || '').trim();
  if (!envUrl) return;

  const envPath = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;

  const parsed = dotenv.parse(fs.readFileSync(envPath));
  const dotEnvUrl = (parsed.SUPABASE_URL || '').trim();
  if (!dotEnvUrl || dotEnvUrl === envUrl) return;

  let envHost = '';
  let dotEnvHost = '';
  try {
    envHost = new URL(envUrl).hostname;
    dotEnvHost = new URL(dotEnvUrl).hostname;
  } catch {
    return;
  }
  if (!envHost || !dotEnvHost || envHost === dotEnvHost) return;

  try {
    await dns.promises.lookup(envHost);
    return;
  } catch {
    try {
      await dns.promises.lookup(dotEnvHost);
    } catch {
      return;
    }
  }

  for (const key of [
    'SUPABASE_URL',
    'SUPABASE_ANON_KEY',
    'SUPABASE_SERVICE_ROLE_KEY',
    'SUPABASE_STORAGE_BUCKET',
  ] as const) {
    if (parsed[key]) {
      process.env[key] = parsed[key];
    }
  }

  console.warn(
    `[startup] Environment SUPABASE_URL host "${envHost}" failed DNS lookup; using active Supabase config from .env ("${dotEnvHost}"). Update your environment secrets to remove the stale URL.`
  );
}

async function startServer() {
  await resolveSupabaseEnvFallback();
  const usingSupabase = isSupabaseConfigured();
  let backendReady = false;
  let lastStartupError: string | null = null;
  let retryTimer: NodeJS.Timeout | null = null;

  const bootstrapBackend = async (): Promise<void> => {
    await assertSupabaseReady();
    initDatabase();
    await provisionAdminFromEnv();
    await ensureEvidenceVaultFilesOnDisk();
    backendReady = true;
    lastStartupError = null;
  };

  try {
    await bootstrapBackend();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (err instanceof SupabaseTransientNetworkError || isTransientNetworkError(msg)) {
      lastStartupError = msg;
      console.warn(
        `[startup] Supabase temporarily unreachable (${msg}). Starting server in fail-closed 503 mode (SQLite fallback disabled) and retrying in background.`
      );
    } else {
      throw err;
    }
  }

  const app = express();
  app.set('trust proxy', 1);

  app.use('/api', (req, res, next) => {
    if (backendReady) {
      next();
      return;
    }
    if (req.path === '/health') {
      res.status(503).json({
        ok: false,
        initializing: true,
        databaseBackend: usingSupabase ? 'supabase-postgres' : 'sqlite',
        storageBackend: usingSupabase ? 'supabase-storage' : 'local-fs',
        storageBucket: usingSupabase ? getSupabaseStorageBucket() : null,
        error: lastStartupError || 'Connecting to Supabase backend.',
      });
      return;
    }
    res.status(503).json({
      error: 'Database backend is temporarily unreachable; retrying Supabase connection. Silent fallback to SQLite is disabled.',
    });
  });

  registerApiRoutes(app);

  if (!backendReady) {
    let delayMs = 3000;
    const scheduleRetry = () => {
      retryTimer = setTimeout(async () => {
        try {
          await bootstrapBackend();
          console.log('[startup] Supabase connection recovered; API backend is now active.');
        } catch (retryErr) {
          const msg = retryErr instanceof Error ? retryErr.message : String(retryErr);
          if (retryErr instanceof SupabaseTransientNetworkError || isTransientNetworkError(msg)) {
            lastStartupError = msg;
            delayMs = Math.min(delayMs * 1.5, 15_000);
            scheduleRetry();
          } else {
            console.error('Supabase startup check failed permanently:', retryErr);
            process.exit(1);
          }
        }
      }, delayMs);
      retryTimer.unref();
    };
    scheduleRetry();
  }

  const server = http.createServer(app);
  setupWebSocketServer(server);

  let viteServer: { close: () => Promise<void> } | null = null;
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    viteServer = vite;
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use('/Ai-Evidence-Analyser', express.static(distDir));
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

    const portArgIdx = process.argv.indexOf('--port');
  const cliPort = portArgIdx >= 0 ? Number(process.argv[portArgIdx + 1]) : NaN;
  const port = Number.isFinite(cliPort)
    ? cliPort
    : (Number(process.env.PORT) || 3000);

  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${port} is already in use. Exiting.`);
    } else {
      console.error('HTTP server error:', err);
    }
    if (retryTimer) clearTimeout(retryTimer);
    stopDemoSimulationTimerOnShutdown();
    closeWebSocketServer();
    process.exit(1);
  });

  const shutdown = async () => {
    if (retryTimer) clearTimeout(retryTimer);
    stopDemoSimulationTimerOnShutdown();
    closeWebSocketServer();
    if (viteServer) {
      await viteServer.close().catch(() => {});
    }
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref();
  };

  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);

  server.listen(port, '0.0.0.0', () => {
    console.log(`AI Evidence Analyzer server running on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start AI Evidence Analyzer server:', err);
  process.exit(1);
});
