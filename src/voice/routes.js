// src/voice/routes.js (chir)
//
// HTTP webhooks Twilio calls (INTERFACES.md section 8). Each returns TwiML.
import express from 'express';
import { openDatabase } from '../memory/db.js';
import { checkinCallback, answerCheckin } from '../jobs/checkin.js';
import { twilioWebhook } from '../shared/twilioAuth.js';
import { withTimeout } from '../shared/withTimeout.js';
import { makeLogger } from '../shared/logger.js';
import { buildRelayTwiml } from './twiml.js';
import { memory } from './memory.js';

const log = makeLogger('voice');
export const voiceRouter = express.Router();

voiceRouter.use(express.urlencoded({ extended: false }), twilioWebhook());

for (const kind of ['call-status','amd','checkin-answer']) {
  voiceRouter.post('/'+kind,(req,res)=>{
    const db=openDatabase();
    try {
      const call=checkinCallback(db,kind,req.query.checkin,req.body);
      if (!call) return res.sendStatus(404);
      if (kind==='checkin-answer') return res.type('text/xml').send(answerCheckin(call));
      res.sendStatus(204);
    } finally { db.close(); }
  });
}

// The number's "A call comes in" webhook.
voiceRouter.post('/incoming', async (req, res) => {
  const { CallSid, From } = req.body;
  log.info('incoming call', { callSid: CallSid });
  const mem = await memory();
  const elder = await withTimeout(mem.getElderByPhone(From), 300, null);
  // Greeting by name is OK on inbound (S8): it reveals nothing they didn't know.
  const welcomeGreeting = elder
    ? `Namaste ${elder.preferredName || elder.name}! Saathi here. How are you today?`
    : undefined;
  res.type('text/xml').send(
    buildRelayTwiml({ elderId: elder?.id, direction: 'inbound', lang: elder?.preferredLang, welcomeGreeting }),
  );
});

// Outbound calls (Friend's scheduler, or scripts/call-me.js) point Twilio here.
voiceRouter.post('/outbound-twiml', async (req, res) => {
  const elderId = req.query.elderId;
  log.info('outbound call answered', { callSid: req.body.CallSid, elderId });
  const mem = await memory();
  const context = elderId ? await withTimeout(mem.getCallContext(elderId), 500, null) : null;
  const name = context?.elder?.preferredName || context?.elder?.name;
  const welcomeGreeting = name ? `Namaste ${name}! Saathi here, calling for our daily chat. Is this a good time?` : undefined;
  res
    .type('text/xml')
    .send(buildRelayTwiml({ elderId, direction: 'outbound-checkin', lang: context?.elder?.preferredLang, welcomeGreeting }));
});

// Twilio fetches this after we send {type:"end"}. SOS / transfer goes here later.
voiceRouter.post('/relay-action', (req, res) => {
  log.info('relay ended', { callSid: req.body.CallSid, status: req.body.SessionStatus });
  // TODO Phase 2: read req.body.HandoffData -> return <Dial><Conference> TwiML.
  res.type('text/xml').send('<Response><Hangup/></Response>');
});
