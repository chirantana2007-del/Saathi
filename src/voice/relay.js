// src/voice/relay.js (chir)
//
// Handles the Conversation Relay WebSocket for one call. Twilio sends JSON
// messages; we answer with JSON messages. Message reference:
// https://www.twilio.com/docs/voice/conversationrelay/websocket-messages
//
//  Twilio -> us: setup | prompt | interrupt | dtmf | error | info
//  us -> Twilio: text {token,last} | end {handoffData} | language | play ...
import { makeLogger } from '../shared/logger.js';
import { withTimeout } from '../shared/withTimeout.js';
import { CallSession } from './session.js';
import { streamReply } from './llm.js';
import { buildSystemPrompt } from './persona.js';
import { redactSensitive } from './redact.js';
import { bindVoiceTools } from './tools.js';
import { memory } from './memory.js';

const log = makeLogger('voice');

export function handleRelayConnection(ws, { streamReplyImpl = streamReply } = {}) {
  let session = null;
  let ready = null; // resolves once setup has loaded memory
  let callSid = null;
  let mem;
  let activeTurn;
  const languages = new Set();

  const send = (msg) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  };

  async function onSetup(msg) {
    callSid = msg.callSid;
    const params = msg.customParameters || {};
    log.info('setup', { callSid, direction: params.direction, from: maskPhone(msg.from) });

    if (params.direction === 'judge-demo') {
      const context = {elder:{name:'Kamala',preferredName:'Kamala ji',profileNotes:'Fictional demo elder who enjoys gardening.'}};
      session = new CallSession({callSid,send,streamReply:streamReplyImpl,systemPrompt:buildSystemPrompt({context,welcomeGreeting:params.welcomeGreeting})});
      return;
    }
    mem = await memory();
    // Contract timeouts (INTERFACES.md section 9): never keep the caller waiting.
    let elderId = params.elderId;
    if (!elderId && params.direction !== 'outbound-checkin') {
      const elder = await withTimeout(mem.getElderByPhone(msg.from), 300, null);
      elderId = elder?.id;
    }
    const context = elderId ? await withTimeout(mem.getCallContext(elderId), 500, null) : null;

    const call = await withTimeout(mem.startCall({ callSid, elderId: context?.elder.id, direction: params.direction || 'inbound' }), 300, null);
    const executeTool = context && call ? bindVoiceTools(mem, context, callSid) : undefined;
    session = new CallSession({
      callSid,
      send,
      streamReply: args => streamReplyImpl({ ...args, executeTool }),
      systemPrompt: buildSystemPrompt({ context, welcomeGreeting: params.welcomeGreeting }),
    });
  }

  ws.on('message', async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return log.warn('non-JSON message ignored');
    }
    // Learning aid: print every message in development so you can read them.
    if (process.env.NODE_ENV !== 'production') log.info(`<- ${msg.type}`, { callSid });

    try {
      switch (msg.type) {
        case 'setup':
          ready = onSetup(msg);
          await ready;
          break;
        case 'prompt':
          await ready;
          if (msg.last === false) break; // partial prompt (only if partialPrompts is on)

          if (msg.lang) languages.add(msg.lang);
          activeTurn = session.handlePrompt(redactSensitive(msg.voicePrompt));
          await activeTurn;
          break;
        case 'interrupt':
          await ready;
          log.info('interrupt', { callSid, heardMs: msg.durationUntilInterruptMs });
          session.handleInterrupt(redactSensitive(msg.utteranceUntilInterrupt));
          break;
        case 'dtmf':
          log.info('dtmf', { callSid, digit: msg.digit });
          // TODO Phase 1/2: digit "9" -> SOS flow (danger.js + Conference).
          break;
        case 'error':
          log.error('twilio error', { callSid, description: msg.description });
          break;
        default:
          break;
      }
    } catch (err) {
      log.error('handler failed', { callSid, type: msg.type, error: err.message });
    }
  });

  ws.on('close', async () => {
    await ready?.catch(() => {});
    log.info('ws closed', { callSid });
    session?.close();
    try {
      await activeTurn;
      if (session && mem) await mem.endCall({ callSid, status: 'completed', transcript: session.history, languages: [...languages] });
    } catch { log.warn('call finalization failed', { callSid }); }
  });
}

function maskPhone(p) {
  return p ? `${p.slice(0, 3)}…${p.slice(-2)}` : p;
}
