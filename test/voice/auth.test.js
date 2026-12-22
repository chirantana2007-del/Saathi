import { test } from 'node:test';
import assert from 'node:assert/strict';
import twilio from 'twilio';
import { verifyWsHandshake } from '../../src/shared/twilioAuth.js';

process.env.TWILIO_AUTH_TOKEN = 'test_token_not_real';
process.env.PUBLIC_HOST = 'example.ngrok-free.app';
process.env.SKIP_TWILIO_SIGNATURE = 'false';

const req = (sig) => ({ url: '/voice/relay', headers: sig ? { 'x-twilio-signature': sig } : {} });

test('WS handshake: valid signature accepted, bad or missing rejected', () => {
  const good = twilio.getExpectedTwilioSignature('test_token_not_real', 'wss://example.ngrok-free.app/voice/relay', {});
  assert.equal(verifyWsHandshake(req(good)), true);
  assert.equal(verifyWsHandshake(req('nope')), false);
  assert.equal(verifyWsHandshake(req()), false);
});

test('SKIP_TWILIO_SIGNATURE is ignored in production', () => {
  process.env.SKIP_TWILIO_SIGNATURE = 'true';
  process.env.NODE_ENV = 'production';
  assert.equal(verifyWsHandshake(req()), false);
  process.env.NODE_ENV = 'test';
  assert.equal(verifyWsHandshake(req()), true);
  process.env.SKIP_TWILIO_SIGNATURE = 'false';
});
