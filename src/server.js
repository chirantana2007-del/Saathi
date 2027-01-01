// src/server.js (shared: change only in a PR both approve)
//
// One Node process serves two kinds of traffic on the same port:
//   1. normal HTTP webhooks (Express): /voice/incoming etc. -> return TwiML
//   2. the Conversation Relay WebSocket at /voice/relay (the live call)
import http from 'node:http';
import { dashboard } from '../dashboard/index.js';
import { startMemoryMaintenance } from './memory/index.js';
import { startCheckins } from './jobs/checkin.js';
import { letterCallbacks } from './jobs/letterDelivery.js';
import { startMemoryLetters } from './jobs/memoryLetter.js';
import { startDailySms } from './jobs/dailySms.js';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { WebSocketServer } from 'ws';
import { voiceRouter } from './voice/routes.js';
import { handleRelayConnection } from './voice/relay.js';
import { verifyWsHandshake } from './shared/twilioAuth.js';
import { makeLogger } from './shared/logger.js';

const log = makeLogger('server');

export function createServer() {
  const app = express();
  app.get('/health', (_req, res) => res.json({ ok: true })); // Friend adds db: true later
  app.use('/dashboard', dashboard);
  app.use('/voice', voiceRouter);
  app.use('/sms', letterCallbacks);

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  // A WebSocket starts life as an HTTP request with "Upgrade: websocket".
  // We check the path and the Twilio signature BEFORE accepting it.
  server.on('upgrade', (req, socket, head) => {
    const { pathname } = new URL(req.url, 'http://x');
    if (pathname !== '/voice/relay' || !verifyWsHandshake(req)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => handleRelayConnection(ws));
  });

  return server;
}

// Start only when run directly (tests import createServer without listening).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const name of ['ANTHROPIC_API_KEY', 'PUBLIC_HOST', 'TWILIO_AUTH_TOKEN']) {
    if (!process.env[name]) log.warn(`${name} is not set (see .env.example)`);
  }
  const port = Number(process.env.PORT || 8080);
  createServer().listen(port, () => {
    startDailySms();
    startCheckins();
    if (process.env.USE_MOCK_MEMORY !== 'true') {
      startMemoryMaintenance();
      startMemoryLetters();
    }
    log.info(`listening on http://localhost:${port}`);
    log.info(`Twilio webhook should be https://${process.env.PUBLIC_HOST || '<PUBLIC_HOST>'}/voice/incoming`);
  });
}
