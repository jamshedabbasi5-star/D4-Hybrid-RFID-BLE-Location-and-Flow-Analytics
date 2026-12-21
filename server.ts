import { checkStaleDevices } from './server/fusion/quality.js';
import { reconcileInventoryAndAssociations, runSensorFusionForAsset } from './server/fusion/fusionEngine.js';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import dotenv from 'dotenv';
import { createServer as createViteServer } from 'vite';
import { db, initializeDatabase } from './server/db.js';
import { apiRouter } from './server/routes.js';
import { attachWebSocketServer, broadcastWs } from './server/ws.js';
import { deviceSimulator } from './server/simulator/deviceSimulator.js';
import { liveGatewayClient } from './server/collectors/liveGatewayClient.js';

dotenv.config();

function resolvePort(): number {
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port' && argv[i + 1]) {
      const parsed = Number(argv[i + 1]);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    if (argv[i].startsWith('--port=')) {
      const parsed = Number(argv[i].split('=')[1]);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  const envPort = Number(process.env.PORT);
  const nginxPort = Number(process.env.NGINX_PORT);
  if (Number.isFinite(envPort) && envPort > 0 && envPort !== nginxPort) {
    return envPort;
  }
  return Number(process.env.DEFAULT_APP_PORT || 3000);
}

const PORT = resolvePort();
const IS_PROD = process.env.NODE_ENV === 'production';

async function bootstrap() {
  initializeDatabase();
  deviceSimulator.setBroadcaster(broadcastWs);
  liveGatewayClient.setBroadcaster(broadcastWs);

  const app = express();
  app.use(express.json({ limit: '4mb' }));

  app.use('/api', apiRouter);

  const server = http.createServer(app);
  attachWebSocketServer(server);

  let viteMiddlewareReady = Promise.resolve();

  if (!IS_PROD) {
    viteMiddlewareReady = createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true' ? { server } : false,
      },
      appType: 'spa',
    }).then((vite) => {
      app.use(vite.middlewares);
    });
    app.use(async (req, res, next) => {
      if (req.path.startsWith('/api') || req.path === '/ws') {
        next();
        return;
      }
      await viteMiddlewareReady;
      next();
    });
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Keep silence detection and transfer timeouts running when simulation is paused.
  const monitor = setInterval(() => {
    try {
      checkStaleDevices();
      for (const row of db.prepare("SELECT id FROM assets WHERE data_source='HARDWARE' AND beacon_id IS NOT NULL AND last_seen<? AND movement_state!='SIGNAL_LOST'")
          .all(new Date(Date.now()-30000).toISOString())) runSensorFusionForAsset(String(row.id));
      reconcileInventoryAndAssociations();
    } catch (error) { console.error('Warehouse monitoring cycle failed',error); }
  }, 5000);
  const shutdown = () => {
    clearInterval(monitor);
    deviceSimulator.stop();
    liveGatewayClient.stop();
    try {
      db.close();
    } catch {
      // ignore if already closed
    }
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await viteMiddlewareReady;

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[AIoT Platform] Listening on http://0.0.0.0:${PORT}`);
    // Start live simulator automatically so assets and telemetry stream immediately in preview
    deviceSimulator.start(2500);
    // Start live hardware gateway API polling & dispatcher
    liveGatewayClient.start(5000);
  });
}

bootstrap().catch((err) => {
  console.error('Failed to start AIoT Platform server:', err);
  process.exit(1);
});
