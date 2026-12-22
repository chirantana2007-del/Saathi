// src/voice/twiml.js (chir)
//
// TwiML is the XML we hand back to Twilio to say "what to do with this call".
// For Saathi it is always: <Connect><ConversationRelay url="wss://..."/></Connect>
// which tells Twilio: "open a WebSocket to our server, turn the caller's speech
// into text and send it to us, and speak whatever text we send back".
import twilio from 'twilio';

const DEFAULT_GREETING =
  "Namaste! This is Saathi, a computer friend your family set up for a chat. How are you feeling today?";

/**
 * INTERFACES.md section 5. Jobs (Friend) uses this for outbound check-ins too.
 * `welcomeGreeting` is optional (proposed addition to the contract): lets us
 * greet a known elder by name without waiting for the LLM.
 */
export function buildRelayTwiml({ elderId, direction = 'inbound', lang = 'en-IN', welcomeGreeting } = {}) {
  const host = process.env.PUBLIC_HOST;
  if (!host) throw new Error('PUBLIC_HOST is not set (your ngrok domain, no https://)');

  const response = new twilio.twiml.VoiceResponse();
  // `action`: when our server sends {type:"end"} (SOS / transfer), Twilio
  // fetches this URL for the next TwiML. Without it, the call just hangs up.
  const connect = response.connect({ action: `https://${host}/voice/relay-action` });
  const greeting = welcomeGreeting || DEFAULT_GREETING;
  const relay = connect.conversationRelay({
    url: `wss://${host}/voice/relay`,
    welcomeGreeting: greeting,
    language: lang,
    interruptible: 'any',          // caller can barge in by voice or keypad
    welcomeGreetingInterruptible: 'any',
    dtmfDetection: true,           // so we get {type:"dtmf"} when they press 9 (SOS)
    // Not set on purpose: intelligenceService (we don't send transcripts to
    // Twilio analytics, security plan section 12).
  });
  // <Parameter>s arrive in the `setup` message as customParameters.
  relay.parameter({ name: 'direction', value: direction });
  relay.parameter({ name: 'welcomeGreeting', value: greeting }); // so Claude knows what was said
  if (elderId) relay.parameter({ name: 'elderId', value: elderId });
  return response.toString();
}
