CREATE TABLE IF NOT EXISTS elders (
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

CREATE TABLE IF NOT EXISTS family_contacts (
  id            TEXT PRIMARY KEY,            -- fam_...
  elder_id      TEXT NOT NULL REFERENCES elders(id),
  name          TEXT NOT NULL,
  relation      TEXT,                        -- "daughter", "grandson"
  phone         TEXT NOT NULL,               -- E.164
  priority      INTEGER NOT NULL DEFAULT 1,  -- 1 = call first in emergency
  gets_daily_sms     INTEGER NOT NULL DEFAULT 1,
  gets_memory_letter INTEGER NOT NULL DEFAULT 0,
  letter_channel     TEXT DEFAULT 'sms',       -- 'sms' | 'whatsapp'
  verified_at        TEXT                       -- set when they reply YES to the confirm SMS; no letters/SMS before this
);

CREATE TABLE IF NOT EXISTS calls (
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

CREATE TABLE IF NOT EXISTS call_summaries (
  call_id       TEXT PRIMARY KEY REFERENCES calls(id),
  elder_id      TEXT NOT NULL REFERENCES elders(id),
  summary       TEXT NOT NULL,               -- 2-4 sentences, written by Sonnet after the call
  mood          TEXT,                        -- 'happy' | 'ok' | 'low' | 'distressed'
  mood_score    INTEGER,                     -- 1-5, for the dashboard chart
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS memories (                      -- durable facts Saathi should know
  id            TEXT PRIMARY KEY,            -- mem_...
  elder_id      TEXT NOT NULL REFERENCES elders(id),
  fact          TEXT NOT NULL,               -- "Grandson Arjun is starting college in Pune in January"
  category      TEXT,                        -- 'family' | 'health' | 'likes' | 'event' | 'other'
  importance    INTEGER NOT NULL DEFAULT 3,  -- 1-5
  source_call_id TEXT REFERENCES calls(id),
  created_at    TEXT NOT NULL,
  last_used_at  TEXT                         -- for recency ranking
);

CREATE TABLE IF NOT EXISTS stories (
  id            TEXT PRIMARY KEY,            -- sty_...
  elder_id      TEXT NOT NULL REFERENCES elders(id),
  call_id       TEXT REFERENCES calls(id),
  title         TEXT,                        -- "The monsoon of 1971"
  text          TEXT NOT NULL,               -- cleaned retelling in the elder's voice
  lang          TEXT,                        -- language it was told in
  included_in_letter_id TEXT,               -- NULL until sent
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS medications (
  id            TEXT PRIMARY KEY,            -- med_...
  elder_id      TEXT NOT NULL REFERENCES elders(id),
  name          TEXT NOT NULL,               -- "Amlodipine 5mg"
  friendly_name TEXT,                        -- "the small white BP tablet"
  times         TEXT NOT NULL,               -- JSON array of local "HH:MM": ["08:00","20:00"]
  active        INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS med_logs (                      -- one row per dose per day once known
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

CREATE TABLE IF NOT EXISTS alerts (                        -- SOS, danger words, missed check-ins
  id            TEXT PRIMARY KEY,            -- alt_...
  elder_id      TEXT NOT NULL REFERENCES elders(id),
  call_id       TEXT REFERENCES calls(id),
  type          TEXT NOT NULL,               -- 'danger_word' | 'dtmf_sos' | 'missed_checkin' | 'distress_mood'
  detail        TEXT,                        -- "said: 'I fell in the bathroom'"
  status        TEXT NOT NULL DEFAULT 'open',-- 'open' | 'family_connected' | 'family_unreachable' | 'resolved'
  created_at    TEXT NOT NULL,
  resolved_at   TEXT
);

CREATE TABLE IF NOT EXISTS letters (                       -- weekly Memory Letters
  id            TEXT PRIMARY KEY,
  elder_id      TEXT NOT NULL REFERENCES elders(id),
  week_start    TEXT NOT NULL,               -- local date of Monday
  body          TEXT NOT NULL,
  sent_at       TEXT
);

CREATE TABLE IF NOT EXISTS daily_sms (
  contact_id TEXT NOT NULL REFERENCES family_contacts(id) ON DELETE CASCADE,
  local_date TEXT NOT NULL,
  status TEXT NOT NULL,
  message_sid TEXT,
  PRIMARY KEY (contact_id, local_date)
);

-- A replacement phone number needs its own verification.
CREATE TRIGGER IF NOT EXISTS family_phone_changed
AFTER UPDATE OF phone ON family_contacts WHEN OLD.phone <> NEW.phone
BEGIN
  UPDATE family_contacts SET verified_at=NULL WHERE id=NEW.id;
END;

CREATE TABLE IF NOT EXISTS daily_checkins (
  elder_id TEXT NOT NULL REFERENCES elders(id) ON DELETE CASCADE,
  local_date TEXT NOT NULL,
  call_id TEXT NOT NULL UNIQUE REFERENCES calls(id) ON DELETE CASCADE,
  PRIMARY KEY(elder_id,local_date)
);

CREATE TABLE IF NOT EXISTS checkin_retries (
  first_call_id TEXT NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
  attempt INTEGER NOT NULL CHECK(attempt IN (2,3)),
  call_id TEXT NOT NULL UNIQUE REFERENCES calls(id) ON DELETE CASCADE,
  PRIMARY KEY(first_call_id,attempt)
);
CREATE TABLE IF NOT EXISTS missed_checkin_sms (
  call_id TEXT PRIMARY KEY REFERENCES calls(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  message_sid TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS one_letter_per_elder_week ON letters(elder_id,week_start);

CREATE TABLE IF NOT EXISTS letter_deliveries (
  letter_id TEXT NOT NULL REFERENCES letters(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL REFERENCES family_contacts(id) ON DELETE CASCADE,
  part INTEGER NOT NULL,
  channel TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,
  message_sid TEXT,
  PRIMARY KEY(letter_id,contact_id,part)
);

CREATE TABLE IF NOT EXISTS family_accounts (
  login TEXT PRIMARY KEY,
  elder_id TEXT NOT NULL UNIQUE REFERENCES elders(id) ON DELETE CASCADE,
  password_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS family_sessions (
  token_hash TEXT PRIMARY KEY,
  login TEXT NOT NULL REFERENCES family_accounts(login) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS judge_attempts (
  token TEXT PRIMARY KEY,
  phone TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  verify_sid TEXT,
  checks INTEGER NOT NULL DEFAULT 0,
  called_at INTEGER
);
