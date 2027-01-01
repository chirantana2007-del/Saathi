# INTERFACES.md: the Saathi contract

> **Status:** DRAFT. Becomes binding when both chir and Friend tick the Day-1 checklist at the bottom.
> **Rule:** any change to this file goes in its own PR (chir opens and merges all PRs), and only after **both** people agree in writing (a PR comment or a chat message), before code that depends on it.

---

## 1. Why we agree on a contract first

Saathi has two halves that meet in a few places:

- **chir's voice side** (`src/voice/`) runs live phone calls. It needs to *read* who's calling and what Saathi remembers, and *write* what happened (medicine taken, mood, stories, SOS).
- **Friend's memory and jobs side** (`src/memory/`, `src/jobs/`, `dashboard/`) stores everything, makes outbound calls, sends SMS/WhatsApp and shows the dashboard.

If we each guess what the other's function returns, we find out on Dec 31 that `elder.phone` is `"9876543210"` on one side and `"+919876543210"` on the other, or that one side expects `takenAt` and the other writes `taken_at`. Integration day then becomes debugging day.

A contract fixes the **shapes and names at the seams** (function signatures, JSON objects, table names, env vars, webhook URLs). Inside your own folder you can do anything. This is how real teams work in parallel, and it's also how you'll get good use out of AI tools: Claude Code and Codex both read this file, so they write code that fits together.

**How to decide each piece (the basis):** for every choice below ask four questions:
1. **Does it work for the live judges' number?** (always on, survives restarts)
2. **Is it simple enough to finish in 30 days by two students?**
3. **Is it fast enough for a phone call?** (anything on the live call path must be milliseconds, not seconds)
4. **Will we learn something real from it?**

---

## 2. Storage: where data lives

| Option | Good | Bad | Fit for us |
|---|---|---|---|
| **SQLite file** (via `better-sqlite3`) | Zero setup, one file, very fast (in-process, ~1 ms reads), real SQL to learn, easy to inspect with DB Browser | Lives on one machine. On hosts with no persistent disk (e.g. free tiers that wipe on redeploy) the data vanishes | ✅ **Recommended**, *if* the host gives a persistent volume (Railway volume, Fly volume, Render paid disk). Put the file at `DATABASE_PATH=/data/saathi.db` |
| **Postgres** (Supabase / Neon / Railway Postgres) | Real server DB, survives anything, Supabase has a nice table viewer, both can connect from laptops to one shared DB | Network hop on every query (~20–80 ms), connection strings, free tiers may pause after inactivity | Good fallback. Choose this if our host has no persistent disk |
| **Firestore** | No server, real-time listeners for the dashboard | No SQL, awkward queries ("all meds not taken today"), new SDK to learn, vendor lock-in | ❌ Not for us |
| **JSON files** | Simplest possible | Concurrent writes corrupt files, no queries, no learning value | ❌ Only for mock data |

**Recommendation:** SQLite behind a small data-access layer (`src/memory/index.js`). Because the voice side only ever calls the functions in section 5, **we can switch to Postgres later without chir changing a line.** That's the real power of the contract.

**Dev vs prod:** each of you has a local `saathi.db` seeded with the same mock data (section 11). Prod has its own DB on the host volume. Never point local code at the prod DB.

---

## 3. Conventions (the small things that cause the big bugs)

| Thing | Rule | Why |
|---|---|---|
| Phone numbers | Always **E.164**: `+919876543210`. Normalise at the edge (`normalizePhone()` in `src/memory/phone.js`) | Twilio sends E.164 in `From`/`To`. One format = lookups always match |
| IDs | Text IDs with a prefix: `eld_…`, `fam_…`, `call_…`, `mem_…`, `sty_…`, `med_…`, `alt_…` (use `crypto.randomUUID()` after the prefix) | Readable in logs; you can tell what an id is at a glance |
| Phone as key? | Phone is a **unique lookup field**, **not** the primary key | Phones change, a family member may also be an elder, and calls rows shouldn't break if a number changes |
| Twilio ids | Store `callSid` (`CA…`) and `messageSid` (`SM…`) as given | Lets us match webhooks to rows |
| Timestamps | Store **UTC ISO 8601** strings: `2026-12-24T03:30:00.000Z` | Servers run in UTC; no ambiguity |
| Timezone | Each elder has `timezone` (default `Asia/Kolkata`). Convert to local only for display, schedules and "today" | "Did she take her 8 AM tablet *today*?" depends on her day, not the server's |
| Local times of day | Medicine/check-in times as `"HH:MM"` in the elder's timezone, e.g. `"08:00"` | Humans think in local clock times |
| Languages | BCP-47 codes exactly as Relay uses: `en-IN`, `hi-IN`, `kn-IN` | Pass straight to Relay without mapping |
| JSON keys in JS | `camelCase` in JS objects, `snake_case` in SQL columns; conversion happens only inside `src/memory/` | Each side uses its normal style; one place converts |
| Booleans in SQLite | `0/1` in SQL, `true/false` in JS | SQLite has no boolean type |

---

## 4. Schema (v1)

```sql
CREATE TABLE elders (
  id              TEXT PRIMARY KEY,          -- eld_...
  name            TEXT NOT NULL,             -- "Kamala"
  preferred_name  TEXT,                      -- "Kamala ji" (what Saathi calls her)
  phone           TEXT NOT NULL UNIQUE,      -- E.164
  timezone        TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  preferred_lang  TEXT NOT NULL DEFAULT 'en-IN',
  checkin_time    TEXT,                      -- "10:30" local, NULL = no daily call
  profile_notes   TEXT,                      -- short free text: "Widow, loves gardening, hard of hearing in left ear"
  created_at      TEXT NOT NULL
);

CREATE TABLE family_contacts (
  id            TEXT PRIMARY KEY,            -- fam_...
  elder_id      TEXT NOT NULL REFERENCES elders(id),
  name          TEXT NOT NULL,
  relation      TEXT,                        -- "daughter", "grandson"
  phone         TEXT NOT NULL,               -- E.164
  priority      INTEGER NOT NULL DEFAULT 1,  -- 1 = call first in emergency
  gets_daily_sms     INTEGER NOT NULL DEFAULT 1,
  gets_memory_letter INTEGER NOT NULL DEFAULT 0,
  letter_channel     TEXT DEFAULT 'sms',      -- 'sms' | 'whatsapp'
  verified_at        TEXT                       -- set when they reply YES to the confirm SMS; no letters/SMS before this
);

CREATE TABLE calls (
  id            TEXT PRIMARY KEY,            -- call_...
  call_sid      TEXT UNIQUE,                 -- Twilio CA...
  elder_id      TEXT REFERENCES elders(id),  -- NULL if unknown caller
  direction     TEXT NOT NULL,               -- 'inbound' | 'outbound-checkin'
  status        TEXT NOT NULL,               -- 'in-progress' | 'completed' | 'no-answer' | 'voicemail' | 'failed'
  answered_by   TEXT,                        -- AMD result: 'human' | 'machine_end_beep' | ...
  attempt       INTEGER NOT NULL DEFAULT 1,  -- retry number for check-ins
  started_at    TEXT NOT NULL,
  ended_at      TEXT,
  languages     TEXT,                        -- JSON array: ["en-IN","kn-IN"]
  transcript    TEXT                         -- REDACTED + ENCRYPTED JSON array of {role, content, lang, at}; set to NULL by purgeOldTranscripts() after summary (max 7 days)
);

CREATE TABLE call_summaries (
  call_id       TEXT PRIMARY KEY REFERENCES calls(id),
  elder_id      TEXT NOT NULL REFERENCES elders(id),
  summary       TEXT NOT NULL,               -- 2-4 sentences, written by Sonnet after the call
  mood          TEXT,                        -- 'happy' | 'ok' | 'low' | 'distressed'
  mood_score    INTEGER,                     -- 1-5, for the dashboard chart
  created_at    TEXT NOT NULL
);

CREATE TABLE memories (                      -- durable facts Saathi should know
  id            TEXT PRIMARY KEY,            -- mem_...
  elder_id      TEXT NOT NULL REFERENCES elders(id),
  fact          TEXT NOT NULL,               -- "Grandson Arjun is starting college in Pune in January"
  category      TEXT,                        -- 'family' | 'health' | 'likes' | 'event' | 'other'
  importance    INTEGER NOT NULL DEFAULT 3,  -- 1-5
  source_call_id TEXT REFERENCES calls(id),
  created_at    TEXT NOT NULL,
  last_used_at  TEXT                         -- for recency ranking
);

CREATE TABLE stories (
  id            TEXT PRIMARY KEY,            -- sty_...
  elder_id      TEXT NOT NULL REFERENCES elders(id),
  call_id       TEXT REFERENCES calls(id),
  title         TEXT,                        -- "The monsoon of 1971"
  text          TEXT NOT NULL,               -- cleaned retelling in the elder's voice
  lang          TEXT,                        -- language it was told in
  included_in_letter_id TEXT,               -- NULL until sent
  created_at    TEXT NOT NULL
);

CREATE TABLE medications (
  id            TEXT PRIMARY KEY,            -- med_...
  elder_id      TEXT NOT NULL REFERENCES elders(id),
  name          TEXT NOT NULL,               -- "Amlodipine 5mg"
  friendly_name TEXT,                        -- "the small white BP tablet"
  times         TEXT NOT NULL,               -- JSON array of local "HH:MM": ["08:00","20:00"]
  active        INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE med_logs (                      -- one row per dose per day once known
  id            TEXT PRIMARY KEY,
  medication_id TEXT NOT NULL REFERENCES medications(id),
  elder_id      TEXT NOT NULL REFERENCES elders(id),
  local_date    TEXT NOT NULL,               -- "2026-12-24" in elder's timezone
  slot          TEXT NOT NULL,               -- "08:00"
  status        TEXT NOT NULL,               -- 'taken' | 'skipped' | 'unknown'
  call_id       TEXT REFERENCES calls(id),
  logged_at     TEXT NOT NULL,
  UNIQUE (medication_id, local_date, slot)
);

CREATE TABLE alerts (                        -- SOS, danger words, missed check-ins
  id            TEXT PRIMARY KEY,            -- alt_...
  elder_id      TEXT NOT NULL REFERENCES elders(id),
  call_id       TEXT REFERENCES calls(id),
  type          TEXT NOT NULL,               -- 'danger_word' | 'dtmf_sos' | 'missed_checkin' | 'distress_mood'
  detail        TEXT,                        -- "said: 'I fell in the bathroom'"
  status        TEXT NOT NULL DEFAULT 'open',-- 'open' | 'family_connected' | 'family_unreachable' | 'resolved'
  created_at    TEXT NOT NULL,
  resolved_at   TEXT
);

CREATE TABLE letters (                       -- weekly Memory Letters
  id            TEXT PRIMARY KEY,
  elder_id      TEXT NOT NULL REFERENCES elders(id),
  week_start    TEXT NOT NULL,               -- local date of Monday
  body          TEXT NOT NULL,
  sent_at       TEXT
);
```

**Why a separate `reminders` table isn't here:** reminders are derived from `medications.times` + `med_logs` ("which slots today have no `taken` log yet?"). Storing them twice means keeping two things in sync. If we later need one-off reminders ("doctor appointment Friday"), add a `reminders` table in a contract PR.

**Why `memories` and `call_summaries` are separate:** summaries are "what happened on Tuesday" (they age out). Memories are "facts that stay true" (grandson's name, favourite song). The prompt uses them differently (section 6).

---

## 5. The function interface (voice ⇄ memory)

All functions live in `src/memory/index.js`, are `async`, and **never throw on "not found"** (return `null` or `[]`). They throw only on real errors, which the voice side catches (section 8).

### Read: called by voice at call start

```js
/** Find an elder by their phone. Accepts any format; normalises internally. */
getElderByPhone(phone: string): Promise<Elder | null>

/** Everything Saathi needs to know, already trimmed to the token budget. */
getCallContext(elderId: string, opts?: { now?: Date }): Promise<CallContext>
```

Example `CallContext`:
```json
{
  "elder": {
    "id": "eld_7f3a",
    "name": "Kamala",
    "preferredName": "Kamala ji",
    "phone": "+919876543210",
    "timezone": "Asia/Kolkata",
    "preferredLang": "kn-IN",
    "profileNotes": "Widow, 74, loves her guava tree and old Rajkumar films. Slightly hard of hearing."
  },
  "family": [
    { "id": "fam_21", "name": "Priya", "relation": "daughter" }
  ],
  "facts": [
    { "id": "mem_9", "fact": "Grandson Arjun starts college in Pune in January", "category": "family" },
    { "id": "mem_4", "fact": "Knee pain in the mornings, uses a walking stick", "category": "health" }
  ],
  "recentSummaries": [
    { "date": "2026-12-23", "summary": "Talked about the guava tree fruiting. Felt lonely in the evening. Took morning tablet.", "mood": "ok" }
  ],
  "medsDueToday": [
    { "medicationId": "med_2", "friendlyName": "the small white BP tablet", "slot": "08:00", "status": "unknown" },
    { "medicationId": "med_2", "friendlyName": "the small white BP tablet", "slot": "20:00", "status": "unknown" }
  ],
  "localNow": "2026-12-24T10:32:00+05:30"
}
```

### Write: called by voice during or after the call

```js
/** Phones for SOS / transfer. Called by voice code only, NEVER put in the LLM prompt (security S7). */
getEmergencyContacts(elderId: string): Promise<Array<{ id, name, relation, phone, priority }>>

startCall({ callSid, elderId, direction }): Promise<{ callId: string }>
endCall({ callSid, status, transcript, languages }): Promise<void>   // triggers the async summary job

logMedicine({ elderId, medicationId, slot, status, callSid }): Promise<void>  // 'taken'|'skipped'
logMood({ elderId, callSid, mood, note? }): Promise<void>
saveStory({ elderId, callSid, title?, text, lang }): Promise<{ storyId: string }>
saveFact({ elderId, callSid, fact, category?, importance? }): Promise<{ memoryId: string }>
createAlert({ elderId, callSid, type, detail }): Promise<{ alertId: string }>
updateAlert({ alertId, status }): Promise<void>

// Privacy (Friend implements; dashboard and nightly job call them)
deleteElderData(elderId: string): Promise<{ deletedRows: number }>
purgeOldTranscripts(olderThanDays = 7): Promise<number>
```

**Every text value passed into these functions has already been through `redactSensitive()`** (voice side). The memory side encrypts the sensitive columns listed in section 10 before writing and decrypts on read, so callers always see plain JS strings.

These map 1:1 to Claude **tools** on the voice side. Example tool call from Claude, and what voice passes on:

```json
// Claude tool_use
{ "name": "log_medicine", "input": { "medication_id": "med_2", "slot": "08:00", "status": "taken" } }
// voice calls
logMedicine({ elderId: "eld_7f3a", medicationId: "med_2", slot: "08:00", status: "taken", callSid: "CA123..." })
```

### Called by jobs (Friend) into voice (chir)

Only one: the TwiML that starts a Relay session for an outbound call.
```js
// src/voice/twiml.js
buildRelayTwiml({ elderId, direction, lang, welcomeGreeting? }): string   // returns the <Response><Connect><ConversationRelay ...> XML
```
The optional string `welcomeGreeting` sets the spoken greeting. Omitting it uses the default Saathi greeting.

Jobs calls `client.calls.create({ url: \`https://${PUBLIC_HOST}/voice/outbound-twiml?elderId=...\` , ... })`; that route (owned by chir) uses `buildRelayTwiml`.

---

## 6. How memory gets into the prompt

| Option | Tokens per call | Latency | Quality | Verdict |
|---|---|---|---|---|
| **Full transcripts** of all past calls | Grows forever (10k+ in a week) | Slower first token, higher cost | Noisy; model gets lost | ❌ |
| **Last N call summaries** | ~100 tokens each | Fine | Good for "how was your week", forgets old facts | ✅ part of it |
| **Retrieved facts** (top-K by importance + recency) | ~20 tokens each | Fine | Remembers durable things forever | ✅ part of it |
| **Embeddings / vector search** | Small | Extra API call (~200 ms) | Best recall for huge histories | ⏸ Overkill for a hackathon. Mention as "future work" |

**Recommendation: a hybrid with a fixed budget.** `getCallContext` returns:
- profile (always) ~100 tokens
- up to **12 facts**, ranked by `importance DESC, last_used_at DESC` ~250 tokens
- last **3 summaries** ~300 tokens
- today's meds ~80 tokens

**Total memory budget ≈ 800 tokens**, plus persona prompt ≈ 1,000 tokens. Keep the system prompt identical across turns so Anthropic **prompt caching** can reuse it (cheaper and faster first token).

**When memory is written:** never on the live path except tiny inserts (tool calls). The heavy work (summarising the transcript, extracting new facts, scoring mood) runs **after** `endCall`, in a background job with Sonnet, so it costs zero call latency.

---

## 7. Environment variables (exact names)

```
# Twilio
TWILIO_ACCOUNT_SID=
TWILIO_AUTH_TOKEN=
TWILIO_NUMBER=               # E.164, our Saathi number
TWILIO_WHATSAPP_FROM=        # e.g. whatsapp:+14155238886 (sandbox)

# Server
PORT=8080
PUBLIC_HOST=                 # hostname only, no https:// (ngrok domain locally, host domain in prod)
NODE_ENV=development         # 'development' | 'production'

# LLM
ANTHROPIC_API_KEY=
LIVE_MODEL=claude-haiku-5-5
OFFLINE_MODEL=claude-sonnet-5-5

# Data
DATABASE_PATH=./data/saathi.db
USE_MOCK_MEMORY=false        # true = voice uses src/memory/mock.js (section 11)

# Security
TWILIO_API_KEY=              # SK... revocable key used by the app's REST client
TWILIO_API_SECRET=
DATA_ENCRYPTION_KEY=         # 32 random bytes, base64. Generate: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"

# Dashboard / judges
SESSION_SECRET=
TRIGGER_CODE=                # code we give judges in the submission
DASHBOARD_PASSWORD=
TRIGGER_MAX_CALLS_PER_HOUR=3
TRIGGER_ALLOWED_COUNTRIES=+1,+91,+44
```

Rule: a new variable is added to `.env.example` **in the same PR** that first uses it.

---

## 8. Webhooks and events (who owns which URL)

All paths are relative to `https://${PUBLIC_HOST}`. **Validate the Twilio signature** on every webhook (`twilio.validateRequest`) in production.

| Path | Method | Called by | Owner | Purpose |
|---|---|---|---|---|
| `/voice/incoming` | POST | Twilio (number's Voice URL) | chir | Inbound call → Relay TwiML |
| `/voice/relay` | WSS | Twilio Conversation Relay | chir | The live conversation |
| `/voice/outbound-twiml` | POST | Twilio (from `calls.create`) | chir | Outbound check-in → Relay TwiML |
| `/voice/relay-action` | POST | Twilio after `end` message | chir | Returns Conference TwiML for SOS / transfer (reads `HandoffData`) |
| `/voice/conference-events` | POST | Conference status callback | chir | `join` / `leave` / `end` → `updateAlert` |
| `/voice/call-status` | POST | Call `statusCallback` (`initiated ringing answered completed`) | Friend | Updates `calls.status`, triggers retry on `no-answer` / `busy` / `failed` |
| `/voice/amd` | POST | `asyncAmdStatusCallback` | Friend | `AnsweredBy`: `human` → let call continue; `machine_end_beep` / `machine_end_silence` / `machine_end_other` → play short voicemail, mark `voicemail`, schedule retry |
| `/sms/status` | POST | Message `statusCallback` | Friend | `queued sent delivered undelivered failed` → log; on `failed` try next channel |
| `/sms/incoming` | POST | Twilio (number's Messaging URL) | Friend | Family replies (e.g. "STOP", "CALL") |
| `/dashboard/*` | GET/POST | Browser | Friend | Dashboard + judge "Call me" trigger |
| `/health` | GET | Uptime pinger | Friend | Returns `{ ok: true, db: true }` |

**Retry policy for check-ins (Friend):** attempt 1 at `checkin_time`; if no human, retry at +15 min and +30 min; after attempt 3, `createAlert({ type: 'missed_checkin' })` and SMS the priority-1 family contact.

**SOS handoff payload (chir → chir, via Twilio):**
```json
{ "reason": "danger_word", "alertId": "alt_55", "elderId": "eld_7f3a",
  "whisper": "Saathi here. Kamala ji says she slipped in the bathroom and her knee hurts. She is on the line now." }
```

---

## 9. Error handling and fallbacks

The rule: **a phone call must never go silent because of our database.**

| Failure | What voice does |
|---|---|
| `getElderByPhone` slower than **300 ms** or throws | Continue as "unknown caller": warm generic greeting, no memory. Log it |
| `getCallContext` slower than **500 ms** | Start with profile only; the `welcomeGreeting` in TwiML covers the wait |
| Write functions fail (`logMedicine` etc.) | Don't block the conversation. Queue in memory, retry after call, log error. Saathi still says "Noted!" |
| `createAlert` fails during SOS | **Still** do the transfer. Safety beats bookkeeping |
| LLM stream errors mid-sentence | Send a fallback line ("Sorry, I lost my thought. What were you saying?") with `last: true` |
| Family doesn't join conference within 30 s | Try priority-2 contact; if nobody, SMS all family, stay with elder, `updateAlert('family_unreachable')` |

Implement timeouts with a tiny helper so both sides use the same behaviour:
```js
// src/shared/withTimeout.js
withTimeout(promise, ms, fallbackValue)
```

---

## 10. Security rules (binding for both sides)

Full reasoning and threat table: `SAATHI_PLAN.md` section 12.

| Rule | Detail | Owner |
|---|---|---|
| Redact first | `redactSensitive(text, lang) -> { clean, found: string[] }` in `src/voice/redact.js` runs on every caller utterance **before** history, LLM, logs or any memory write | chir |
| No contact details in prompts | `getCallContext()` never returns phones or addresses. Only `getEmergencyContacts()` does, and only voice code calls it | both |
| Verify Twilio | `src/shared/twilioAuth.js`: `twilioWebhook()` Express middleware for every `/voice/*` and `/sms/*` route, `verifyWsHandshake(req)` for `/voice/relay`. Bad signature = 403 / socket closed | chir writes, both use |
| Encrypted columns | AES-256-GCM via `src/memory/crypto.js`: `elders.profile_notes`, `memories.fact`, `stories.text`, `call_summaries.summary`, `calls.transcript`, `letters.body` | Friend |
| Keep less | Transcripts purged after the summary job, max 7 days | Friend |
| Logs | Only via `src/shared/logger.js`. In production: ids and event names, never transcript text | both |
| Dashboard scoping | `elderId` always comes from the logged-in session, never from the URL or body | Friend |
| No read-back on inbound | Inbound calls don't reveal stored details the elder didn't mention first in this call (caller ID can be spoofed) | chir |
| Messages only to verified family | No SMS/WhatsApp/letter to a contact whose `verified_at` is NULL | Friend |

## 11. Mock data so you can build in parallel

Day 1, Friend writes **`src/memory/mock.js`** (and sends it to chir, who commits it): same function names and return shapes as section 5, returning hard-coded data for two elders:

- **Kamala** (`+919876543210`, Kannada, BP tablet 08:00 & 20:00, daughter Priya, likes her guava tree)
- **Ramesh** (`+919800000001`, Hindi, diabetes tablet 09:00, grandson Arjun, ex-railway clerk who loves cricket stories)

With `USE_MOCK_MEMORY=true`, chir's voice code imports the mock and never needs the real DB until integration. Friend also commits `scripts/seed.js` that loads the **same** two elders into SQLite, so switching from mock to real changes nothing in behaviour.

Also commit **`test/fixtures/relay/`**: sample Relay WebSocket messages (`setup.json`, `prompt.json`, `interrupt.json`, `dtmf-9.json`) for chir's simulator and unit tests.

Contract test (both own it): `test/contract.test.js` runs the same assertions against `mock.js` and the real `index.js`, e.g. "`getCallContext` returns an object with `elder.id`, `facts` array, `medsDueToday` array". If the real one ever drifts from the mock, this test fails.

---

## 12. Decide together on Day 1 (tick each, 45 minutes)

- [x] Storage: SQLite on a Railway persistent volume. Mount the volume at /data and set DATABASE_PATH=/data/saathi.db.
- [ ] Conventions in section 3 accepted (E.164, prefixed ids, UTC + elder timezone, BCP-47 langs, camelCase/snake_case)
- [ ] Schema v1 accepted; any changes written into section 4
- [x] Function names and example shapes in section 5 accepted
- [ ] Memory budget: 12 facts + 3 summaries + today's meds (~800 tokens)
- [ ] Env var names in section 7 copied into `.env.example`
- [ ] Webhook paths and owners in section 8 accepted
- [ ] Timeouts: 300 ms elder lookup, 500 ms context
- [ ] Friend sends `mock.js` + fixtures to chir by: Thu 24 Dec
- [ ] Security rules in section 10 accepted (redact first, no phones in prompts, signature checks, encrypted columns, 7-day transcript purge)
- [ ] Contract changes = separate PR opened by chir, merged only after both agree in writing
- [x] Daily sync: 9:00–9:10 PM IST.
- [x] Friend sends a zip on Google Drive with a few lines explaining the changes.
