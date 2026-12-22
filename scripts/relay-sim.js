// scripts/relay-sim.js: talk to your server like Twilio would, with no phone
// and no call cost. You type what the "caller" says; you see Saathi's tokens
// stream back. Needs `npm run dev` running in another terminal.
//
//   npm run sim                 type a line + Enter = caller speaks
//   /i                          interrupt Saathi now (pretend you heard ~half)
//   /9                          press 9 on the keypad
//   /q                          hang up
import readline from 'node:readline';
import twilio from 'twilio';
import WebSocket from 'ws';

const port = process.env.PORT || 8080;
const host = process.env.PUBLIC_HOST || `localhost:${port}`;
const headers = {};
if (process.env.TWILIO_AUTH_TOKEN) {
  // Sign the handshake exactly like Twilio does, so the real check runs.
  headers['X-Twilio-Signature'] = twilio.getExpectedTwilioSignature(
    process.env.TWILIO_AUTH_TOKEN,
    `wss://${host}/voice/relay`,
    {},
  );
}

const ws = new WebSocket(`ws://localhost:${port}/voice/relay`, { headers });
const callSid = `CAsim${Date.now()}`;
let spoken = ''; // what Saathi has "said" in the current reply
let rl;

ws.on('open', () => {
  ws.send(JSON.stringify({
    type: 'setup',
    sessionId: 'VXsim',
    callSid,
    from: process.env.MY_PHONE || '+15550000000',
    to: process.env.TWILIO_NUMBER || '+15550000001',
    direction: 'inbound',
    customParameters: { direction: 'inbound' },
  }));
  console.log('Connected. Type what the caller says. /i interrupt, /9 keypad 9, /q quit.\n');
  startInput();
});

ws.on('message', (raw) => {
  const msg = JSON.parse(raw.toString());
  if (msg.type === 'text') {
    process.stdout.write(msg.token);
    spoken += msg.token;
    if (msg.last) { process.stdout.write('\n'); spoken = ''; rl?.prompt(); }
  } else {
    console.log('\n<-', msg);
  }
});
ws.on('close', (code) => { console.log(`\nsocket closed (${code})`); process.exit(0); });
ws.on('error', (e) => { console.error('ws error:', e.message); process.exit(1); });

function startInput() {
  rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'you> ' });
  rl.on('line', (line) => {
    const text = line.trim();
    if (text === '/q') return ws.close();
    if (text === '/9') return ws.send(JSON.stringify({ type: 'dtmf', digit: '9' }));
    if (text === '/i') {
      const heard = spoken.slice(0, Math.ceil(spoken.length / 2));
      console.log(`\n[interrupt: you "heard" "${heard}"]`);
      spoken = '';
      return ws.send(JSON.stringify({ type: 'interrupt', utteranceUntilInterrupt: heard, durationUntilInterruptMs: 900 }));
    }
    if (text) {
      spoken = '';
      ws.send(JSON.stringify({ type: 'prompt', voicePrompt: text, lang: 'en-IN', last: true }));
    }
  });
  rl.prompt();
}
