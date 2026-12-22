// src/shared/twilioAuth.js (shared: chir writes, both use). Security rule S3.
//
// Twilio signs every request it sends us with an HMAC of (our URL + POST params),
// keyed by our Auth Token, in the X-Twilio-Signature header. If we recompute the
// same HMAC and it matches, the request really came from Twilio. Anyone else
// (a bot that found our ngrok URL) can't fake it without the Auth Token.
import twilio from 'twilio';
import { makeLogger } from './logger.js';

const log = makeLogger('auth');

function skipAllowed() {
  return process.env.NODE_ENV !== 'production' && process.env.SKIP_TWILIO_SIGNATURE === 'true';
}

function publicUrl(req, scheme) {
  // Behind ngrok/Railway, req.protocol and host are the tunnel's internal view.
  // Twilio signed the PUBLIC URL, so rebuild it from PUBLIC_HOST.
  const host = process.env.PUBLIC_HOST || req.headers.host;
  return `${scheme}://${host}${req.originalUrl ?? req.url}`;
}

/** Express middleware for every /voice/* and /sms/* webhook. Bad signature = 403. */
export function twilioWebhook() {
  return (req, res, next) => {
    if (skipAllowed()) return next();
    const signature = req.get('X-Twilio-Signature');
    const ok =
      signature &&
      twilio.validateRequest(process.env.TWILIO_AUTH_TOKEN, signature, publicUrl(req, 'https'), req.body || {});
    if (ok) return next();
    log.warn('bad webhook signature', { path: req.path });
    res.status(403).send('Forbidden');
  };
}

/**
 * Check the signature on the Conversation Relay WebSocket handshake.
 * `req` is the Node http.IncomingMessage of the upgrade request.
 * Twilio's docs don't say if the signed URL is the wss:// or https:// form,
 * so we accept either (both need the Auth Token, so this is still safe).
 */
export function verifyWsHandshake(req) {
  if (skipAllowed()) return true;
  const signature = req.headers['x-twilio-signature'];
  if (!signature) return false;
  const token = process.env.TWILIO_AUTH_TOKEN;
  for (const scheme of ['wss', 'https']) {
    if (twilio.validateRequest(token, signature, publicUrl(req, scheme), {})) {
      log.info('ws signature ok', { scheme });
      return true;
    }
  }
  log.warn('bad ws signature');
  return false;
}
