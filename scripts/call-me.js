// scripts/call-me.js: make Saathi call YOUR phone (MY_PHONE in .env).
// Useful from India: calling the US number from an Indian mobile is an
// international call on your phone bill; this way Twilio credit pays instead.
// The call uses /voice/outbound-twiml, the same route Friend's check-ins use.
import twilio from 'twilio';

const { TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_API_KEY, TWILIO_API_SECRET, TWILIO_NUMBER, PUBLIC_HOST, MY_PHONE } =
  process.env;
for (const [k, v] of Object.entries({ TWILIO_ACCOUNT_SID, TWILIO_NUMBER, PUBLIC_HOST, MY_PHONE })) {
  if (!v) { console.error(`${k} is missing in .env`); process.exit(1); }
}
// Prefer the revocable API key (security S12); fall back to the Auth Token.
const client = TWILIO_API_KEY
  ? twilio(TWILIO_API_KEY, TWILIO_API_SECRET, { accountSid: TWILIO_ACCOUNT_SID })
  : twilio(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN);

const call = await client.calls.create({
  to: MY_PHONE,
  from: TWILIO_NUMBER,
  url: `https://${PUBLIC_HOST}/voice/outbound-twiml?elderId=eld_demo_kamala`,
  timeLimit: 300, // hard stop after 5 minutes so a forgotten call can't burn credit
});
console.log(`Calling ${MY_PHONE.slice(0, 3)}…${MY_PHONE.slice(-2)}: ${call.sid}`);
