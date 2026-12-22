# Run Saathi's voice core on your laptop (chir)

Goal for Wed 23 Dec: call Saathi's number, hear it greet you, chat, interrupt it.
Time: about 45 minutes the first time.

## 0. What you need once

| Thing | Where | Cost |
|---|---|---|
| Node.js 22+ | nodejs.org (check with `node -v`) | free |
| Anthropic API key | console.anthropic.com → API keys. Claude Pro does **not** include API credit: add $5–10 prepaid and set a monthly limit (Settings → Limits) | Haiku 5.5 is $0.10 / $0.50 per million tokens, so a 5-minute test call is well under 1 cent |
| ngrok | ngrok.com, free account, then claim your **free static domain** (Dashboard → Domains) so the URL never changes | free |
| Twilio Auth Token | Twilio Console home page → Account Info (keep it secret) | |
| Conversation Relay turned on | Console → Voice → Settings → Privacy & Security → accept the AI/ML addendum → Save | |

## 1. Get the code and install

Copy the `saathi/` folder from the project files (until the GitHub repo exists), then:

```bash
cd saathi
npm install
cp .env.example .env
```

Fill these in `.env` (never commit it; the repo will be public):

```
TWILIO_ACCOUNT_SID=AC...            # Console home
TWILIO_AUTH_TOKEN=...               # Console home
TWILIO_NUMBER=+1XXXXXXXXXX          # your Twilio number, E.164
PUBLIC_HOST=your-name.ngrok-free.app   # your static ngrok domain, NO https://
ANTHROPIC_API_KEY=sk-ant-...
MY_PHONE=+91XXXXXXXXXX              # your own phone, E.164. Calls from it are treated as the fake demo elder "Kamala ji"
```

## 2. Test with no phone first (free)

Terminal 1:
```bash
npm run dev          # server on http://localhost:8080, restarts when you save a file
```
Terminal 2:
```bash
npm run sim
```
Type as if you were the caller. You'll see Saathi's reply stream in word by word.
Try `/i` while it's talking (pretend you interrupted), `/9` (keypad 9), `/q` (hang up).
Watch Terminal 1: every WebSocket message is printed (`<- setup`, `<- prompt`, `first token {ms}`, `turn done`). **Read them.** That is the whole protocol.

Run the tests any time: `npm test`.

## 3. Open the tunnel

Twilio is on the internet and your laptop isn't. ngrok gives your laptop a public HTTPS address.

Terminal 3:
```bash
ngrok config add-authtoken <your ngrok token>     # once
ngrok http --url=your-name.ngrok-free.app 8080
```
Check it: open `https://your-name.ngrok-free.app/health` in a browser, you should see `{"ok":true}`.

## 4. Point the Twilio number at your laptop

Console → Phone Numbers → Manage → Active numbers → **+1 985 308 5710** → Voice Configuration:
- **A call comes in:** Webhook, `https://your-name.ngrok-free.app/voice/incoming`, **HTTP POST**
- Save.

Only one laptop can own the webhook at a time. Tell your friend before switching it to yours.

## 5. Make the first call

Two ways:

- **Saathi calls you (cheapest from India):** `npm run call-me`. Twilio rings `MY_PHONE` and pays from the promo credit. The call stops by itself after 5 minutes.
- **You call Saathi:** dial +1 985 308 5710. From an Indian mobile this is an international call on *your* phone bill, so keep it short (or use a VoIP app with a US calling plan).

What a call costs Twilio (from the ~$25 credit): Conversation Relay $0.07/min plus normal voice minutes (outbound to an Indian mobile is the bigger part; check Console → Voice → Pricing → India). Budget about **$0.10–0.20 per minute**, so ~100 test minutes fit easily. Do most testing with `npm run sim` and save phone calls for checking voice, latency and interruptions.

If something breaks: Console → Monitor → **Debugger** shows Twilio's side of the error (e.g. webhook 403, WebSocket couldn't connect).

| Symptom | Likely cause |
|---|---|
| "An application error has occurred" | Server not running, ngrok not running, or wrong webhook URL |
| 403 in the server log | `PUBLIC_HOST` doesn't match the ngrok domain exactly, or wrong Auth Token |
| Greeting plays, then "Sorry, I lost my thought" | `ANTHROPIC_API_KEY` missing / no credit |
| Not greeted by name | `MY_PHONE` doesn't exactly match the number Twilio sees (`+91...`) |

---

## How a call actually works (learn this)

```
Phone ──► Twilio ──POST /voice/incoming──► routes.js returns TwiML:
                                            <Connect><ConversationRelay url="wss://.../voice/relay" welcomeGreeting="Namaste Kamala ji!..."/>
Twilio speaks the welcomeGreeting, opens the WebSocket ──► server.js 'upgrade' → verifyWsHandshake → relay.js
  {type:"setup", callSid, from, customParameters}  → look up elder (300 ms max), build system prompt
  caller speaks → Twilio speech-to-text → {type:"prompt", voicePrompt:"..."}
      session.js sends history to Claude, streams back {type:"text", token:"Hel"} {token:"lo"} ... {token:"", last:true}
      Twilio turns tokens into speech as they arrive (that's why streaming = low latency)
  caller talks over Saathi → Twilio stops speaking → {type:"interrupt", utteranceUntilInterrupt:"Hello Kamala"}
      we abort the Claude stream and cut our saved reply to only what was heard
```

**Files to read, in this order:**
1. `src/voice/twiml.js`: what we tell Twilio to do with a call.
2. `src/server.js`: one port for both HTTP webhooks and the WebSocket.
3. `src/voice/relay.js`: one `switch` over Twilio's message types.
4. `src/voice/session.js`: history, streaming, `AbortController`, interrupt truncation. **The heart of the tech score.**
5. `src/voice/llm.js`: the Claude call (`claude-haiku-5-5`, streaming, thinking off, effort low for the fastest first word).
6. `src/shared/twilioAuth.js`: why nobody else can fake a call into our server.

**Questions to answer yourself (write them in `docs/learning-log.md`):**
- Why does the server reply to `/voice/incoming` with XML, but to the WebSocket with JSON?
- What would Saathi "remember" saying if we didn't truncate on interrupt? Why does that matter for the next turn?
- Why must `addUser` merge two user messages in a row?
- What happens to the call if Claude's API is down? (Find `FALLBACK_LINE`.)
- In the server log, what's your `first token` time? Target: under 800 ms.

## What's next (Dec 24–26)

- [ ] `src/voice/redact.js` + tests (S1): every `voicePrompt` goes through `redactSensitive()` before history/LLM/logs. **Good one to write yourself.**
- [ ] Persona v1 polish in `persona.js` (backstory, AI disclosure on first call).
- [ ] Swap the stand-in in `src/voice/memory.js` for Friend's `src/memory/mock.js` when it lands (Thu 24; chir commits it).
- [ ] Call `startCall` / `endCall` from `relay.js`.
- [ ] Tools (Anthropic Part 3): `log_medicine`, `save_story`, `log_mood`, `escalate`.
- [ ] Press 9 / danger words → `{type:"end", handoffData}` → `/voice/relay-action` → Conference.
