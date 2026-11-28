import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import { initDatabase } from './src/server/db';
import { assertSupabaseReady } from './src/server/supabase';
import { registerApiRoutes } from './src/server/routes';
import { ensureEvidenceVaultFilesOnDisk, provisionAdminFromEnv } from './src/server/seed';
import { closeWebSocketServer, setupWebSocketServer } from './src/server/ws';
import { stopDemoSimulationTimerOnShutdown } from './src/server/demoSimulation';

async function startServer() {
  await assertSupabaseReady();
  initDatabase();
  await provisionAdminFromEnv();
  await ensureEvidenceVaultFilesOnDisk();

  const app = express();
  app.set('trust proxy', 1);

  registerApiRoutes(app);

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
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const portArgIdx = process.argv.indexOf('--port');
  const cliPort = portArgIdx >= 0 ? Number(process.argv[portArgIdx + 1]) : NaN;
  const port = Number(process.env.PORT) || 3000;
    ? cliPort
    : isProd
    ? Number(process.env.PORT || 3000)
    : 3000;

  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${port} is already in use. Exiting.`);
    } else {
      console.error('HTTP server error:', err);
    }
    stopDemoSimulationTimerOnShutdown();
    closeWebSocketServer();
    process.exit(1);
  });

  const shutdown = async () => {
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
