// src/voice/session.js (chir)
//
// One CallSession per phone call. It owns:
//   - history: the messages we send to Claude each turn
//   - the reply currently streaming (so an interrupt can stop it)
//
// The big idea (plan section 1, step 6): when the caller interrupts, Twilio
// stops speaking and tells us what part of our reply they actually HEARD
// (utteranceUntilInterrupt). We cut our saved reply down to that, so Saathi
// never "remembers" saying words the elder never heard.
import { makeLogger } from '../shared/logger.js';

const log = makeLogger('voice');

export const FALLBACK_LINE = "Sorry, I lost my thought for a moment. What were you saying?";

/** Pure helper (unit tested): keep only the part of `full` the caller heard. */
export function truncateToHeard(full, heard) {
  if (!heard || !heard.trim()) return '';
  const i = full.indexOf(heard);
  if (i >= 0) return full.slice(0, i + heard.length);
  // Twilio's text can differ slightly (spacing, punctuation). Then the heard
  // text itself is the best record of what was said.
  return heard;
}

export class CallSession {
  /**
   * @param {object} o
   * @param {string} o.callSid
   * @param {(msg: object) => void} o.send   sends one JSON message to Twilio
   * @param {Function} o.streamReply          llm.streamReply (swappable in tests)
   * @param {string} o.systemPrompt
   */
  constructor({ callSid, send, streamReply, systemPrompt }) {
    this.callSid = callSid;
    this.send = send;
    this.streamReply = streamReply;
    this.systemPrompt = systemPrompt;
    this.history = [];
    this.current = null; // { controller, text, heard }
  }

  addUser(text) {
    const last = this.history.at(-1);
    // Claude expects user/assistant turns to alternate. If our last reply was
    // dropped (interrupted before any word was heard), merge into one user turn.
    if (last?.role === 'user') last.content += `\n${text}`;
    else this.history.push({ role: 'user', content: text });
  }

  addAssistant(text) {
    if (text) this.history.push({ role: 'assistant', content: text });
  }

  /** Caller finished speaking: stream a reply. */
  async handlePrompt(text) {
    if (this.current) this.current.controller.abort(); // a new prompt replaces an old reply
    this.addUser(text);

    const turn = { controller: new AbortController(), text: '', heard: null };
    this.current = turn;
    const started = Date.now();
    let firstTokenMs = null;

    try {
      for await (const chunk of this.streamReply({
        system: this.systemPrompt,
        messages: this.history,
        signal: turn.controller.signal,
      })) {
        if (turn.controller.signal.aborted) break;
        if (firstTokenMs === null) {
          firstTokenMs = Date.now() - started;
          log.info('first token', { callSid: this.callSid, ms: firstTokenMs });
        }
        turn.text += chunk;
        this.send({ type: 'text', token: chunk, last: false });
      }
      if (!turn.controller.signal.aborted) {
        this.send({ type: 'text', token: '', last: true }); // "that's the whole reply"
      }
    } catch (err) {
      if (!turn.controller.signal.aborted) {
        log.error('llm stream failed', { callSid: this.callSid, error: err.message });
        this.send({ type: 'text', token: turn.text ? ` ${FALLBACK_LINE}` : FALLBACK_LINE, last: true });
        turn.text += turn.text ? ` ${FALLBACK_LINE}` : FALLBACK_LINE;
      }
    } finally {
      // Save what the caller heard: everything, or only up to the interrupt.
      this.addAssistant(turn.heard !== null ? truncateToHeard(turn.text, turn.heard) : turn.text);
      if (this.current === turn) this.current = null;
      log.info('turn done', {
        callSid: this.callSid,
        firstTokenMs,
        totalMs: Date.now() - started,
        interrupted: turn.heard !== null,
      });
    }
  }

  /** Caller talked over Saathi. */
  handleInterrupt(utteranceUntilInterrupt = '') {
    if (this.current) {
      // Still streaming from Claude: stop it; finally{} above saves the heard part.
      this.current.heard = utteranceUntilInterrupt;
      this.current.controller.abort();
      return;
    }
    // Claude had finished, but Twilio was still speaking it. Fix the saved reply.
    const last = this.history.at(-1);
    if (last?.role === 'assistant') {
      const cut = truncateToHeard(last.content, utteranceUntilInterrupt);
      if (cut) last.content = cut;
      else this.history.pop();
    }
  }

  close() {
    this.current?.controller.abort();
  }
}
