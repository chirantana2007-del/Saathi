import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRelayTwiml } from '../../src/voice/twiml.js';

test('buildRelayTwiml points Relay at our wss URL with parameters', () => {
  process.env.PUBLIC_HOST = 'example.ngrok-free.app';
  const xml = buildRelayTwiml({ elderId: 'eld_1', direction: 'outbound-checkin', lang: 'hi-IN' });
  assert.match(xml, /<Connect action="https:\/\/example\.ngrok-free\.app\/voice\/relay-action">/);
  assert.match(xml, /<ConversationRelay url="wss:\/\/example\.ngrok-free\.app\/voice\/relay"/);
  assert.match(xml, /language="hi-IN"/);
  assert.match(xml, /dtmfDetection="true"/);
  assert.match(xml, /<Parameter name="elderId" value="eld_1"\/>/);
  assert.doesNotMatch(xml, /intelligenceService/);
});

test('Relay speaks the supplied named greeting or the default when omitted', () => {
  process.env.PUBLIC_HOST = 'example.test';
  const named = buildRelayTwiml({ welcomeGreeting: 'Namaste Kamala ji!' });
  assert.match(named, /welcomeGreeting="Namaste Kamala ji!"/);
  assert.match(buildRelayTwiml(), /welcomeGreeting="Namaste! This is Saathi/);
});
