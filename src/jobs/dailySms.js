import twilio from 'twilio';
import { openDatabase } from '../memory/db.js';
import { decryptField } from '../memory/crypto.js';
import { redactSensitive } from '../voice/redact.js';

function localClock(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const {year, month, day, hour} = Object.fromEntries(parts.map(p => [p.type,p.value]));
  return { day: [year, month, day].join('-'), hour: Number(hour) };
}

function dailyBody(db, elder, day) {
  // Use the call's local day even when the post-call summary finished later.
  const midnight = Date.parse(day + 'T00:00:00Z');
  const summaries = db.prepare(`SELECT s.summary,s.mood,c.started_at FROM call_summaries s
    JOIN calls c ON c.id=s.call_id AND c.elder_id=s.elder_id
    WHERE s.elder_id=? AND c.started_at>=? AND c.started_at<? ORDER BY c.started_at DESC`)
    .all(elder.id, new Date(midnight-86400000).toISOString(), new Date(midnight+2*86400000).toISOString())
    .filter(s => localClock(new Date(s.started_at), elder.timezone).day === day);
  const doses = db.prepare(`SELECT m.friendly_name,m.name,l.slot,l.status FROM med_logs l
    JOIN medications m ON m.id=l.medication_id AND m.elder_id=l.elder_id
    WHERE l.elder_id=? AND l.local_date=? ORDER BY l.slot`).all(elder.id,day);
  const lines = ['Saathi update for '+elder.name+' ('+day+').'];
  const mood = summaries.find(s => s.mood)?.mood;
  if (mood) lines.push('Mood: '+mood+'.');
  for (const d of doses) lines.push(d.slot+' '+(d.friendly_name || d.name)+': '+d.status+'.');
  const highlight = summaries.map(s => decryptField(s.summary)).find(Boolean);
  if (highlight) lines.push(redactSensitive(highlight).slice(0,240));
  if (lines.length === 1) lines.push('No updates recorded today.');
  return lines.join(' ');
}

export async function sendDailySummaries(db, send, now = new Date()) {
  const elders = db.prepare(`SELECT DISTINCT e.id,e.name,e.timezone FROM elders e JOIN family_contacts f
    ON f.elder_id=e.id WHERE f.gets_daily_sms=1 AND nullif(trim(f.verified_at),'') IS NOT NULL`).all();
  const contacts = db.prepare('SELECT id FROM family_contacts WHERE elder_id=?');
  const claim = db.prepare(`INSERT INTO daily_sms(contact_id,local_date,status)
    SELECT id,?,'pending' FROM family_contacts WHERE id=? AND elder_id=? AND gets_daily_sms=1
    AND nullif(trim(verified_at),'') IS NOT NULL
    ON CONFLICT(contact_id,local_date) DO NOTHING RETURNING contact_id`);
  for (const elder of elders) {
    const {day,hour} = localClock(now, elder.timezone);
    if (hour < 21) continue;
    const body = dailyBody(db, elder, day);
    for (const {id} of contacts.all(elder.id)) {
      // Claim before the network call. Concurrent ticks/restarts cannot resend.
      const recipient = db.transaction(() => {
        if (!claim.get(day,id,elder.id)) return null;
        return db.prepare('SELECT phone FROM family_contacts WHERE id=?').get(id);
      })();
      if (!recipient) continue;
      let sid;
      try { sid = (await send({to:recipient.phone,body})).sid; }
      catch (error) {
        if (error.status === 429) {
          db.prepare('DELETE FROM daily_sms WHERE contact_id=? AND local_date=?').run(id,day);
        } else {
          // A network timeout may follow provider acceptance. Keep the claim for reconciliation.
          db.prepare("UPDATE daily_sms SET status='unconfirmed' WHERE contact_id=? AND local_date=?").run(id,day);
        }
        console.warn('[jobs] daily SMS submission failed', {contactId:id});
        continue;
      }
      db.prepare("UPDATE daily_sms SET status='submitted',message_sid=? WHERE contact_id=? AND local_date=?").run(sid,id,day);
    }
  }
}

export function startDailySms() {
  const {TWILIO_ACCOUNT_SID, TWILIO_API_KEY, TWILIO_API_SECRET, TWILIO_AUTH_TOKEN, TWILIO_NUMBER} = process.env;
  if (!TWILIO_ACCOUNT_SID || !TWILIO_NUMBER || !(TWILIO_API_KEY ? TWILIO_API_SECRET : TWILIO_AUTH_TOKEN)) return;
  const client = TWILIO_API_KEY ? twilio(TWILIO_API_KEY,TWILIO_API_SECRET,{accountSid:TWILIO_ACCOUNT_SID})
    : twilio(TWILIO_ACCOUNT_SID,TWILIO_AUTH_TOKEN);
  let running = false;
  async function tick() {
    if (running) return;
    running = true;
    let db;
    try {
      db = openDatabase();
      await sendDailySummaries(db, msg => client.messages.create({...msg,from:TWILIO_NUMBER}));
    } catch { console.warn('[jobs] daily SMS job failed'); }
    finally { db?.close(); running = false; }
  }
  void tick();
  setInterval(tick, 5*60000).unref();
}
