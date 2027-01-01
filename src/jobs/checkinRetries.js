import { randomUUID } from 'node:crypto';

const minute = 60_000;
const missed = call => call.answered_by !== 'human' && (
  ['no-answer','busy','failed','canceled','voicemail'].includes(call.status) ||
  (call.status === 'completed' && ['fax','unknown'].includes(call.answered_by))
);

function claimRetry(db, first, now) {
  return db.transaction(() => {
    const previous = db.prepare(`SELECT c.* FROM calls c WHERE c.id=? OR c.id IN
      (SELECT call_id FROM checkin_retries WHERE first_call_id=?) ORDER BY c.attempt DESC LIMIT 1`).get(first.id,first.id);
    if (!previous || !missed(previous) || previous.attempt >= 3) return;
    const scheduledMinute = Math.floor(Date.parse(first.started_at)/minute)*minute;
    const due = scheduledMinute + previous.attempt*15*minute;
    if (now.getTime()<due || now.getTime()>=due+15*minute) return;
    const id = 'call_'+randomUUID();
    const attempt = previous.attempt+1;
    db.prepare(`INSERT INTO calls(id,elder_id,direction,status,started_at,attempt)
      VALUES(?,?,'outbound-checkin','queued',?,?)`).run(id,first.elder_id,now.toISOString(),attempt);
    db.prepare('INSERT INTO checkin_retries(first_call_id,attempt,call_id) VALUES(?,?,?)').run(first.id,attempt,id);
    return id;
  }).immediate();
}

export async function runRetries(db, now, dialAttempt) {
  const recent = new Date(now.getTime()-45*minute).toISOString();
  const firstCalls = db.prepare(`SELECT c.*,e.phone FROM daily_checkins d JOIN calls c ON c.id=d.call_id
    JOIN elders e ON e.id=d.elder_id WHERE c.started_at>=? AND e.checkin_time IS NOT NULL`).all(recent);
  for (const first of firstCalls) {
    const id = claimRetry(db,first,now);
    if (id) await dialAttempt(id,first.phone);
  }
}

export async function sendMissedAlerts(db, now, send) {
  const finalCalls = db.prepare(`SELECT c.*,e.name FROM checkin_retries r JOIN calls c ON c.id=r.call_id
    JOIN elders e ON e.id=c.elder_id WHERE r.attempt=3 AND NOT EXISTS
    (SELECT 1 FROM missed_checkin_sms s WHERE s.call_id=c.id)`).all();
  for (const call of finalCalls) {
    const contact = db.transaction(() => {
      const latest = db.prepare('SELECT * FROM calls WHERE id=?').get(call.id);
      if (!latest || !missed(latest)) return;
      // One alert and one delivery claim per final call, even after webhook replays.
      const inserted = db.prepare("INSERT INTO missed_checkin_sms(call_id,status) VALUES(?,'pending') ON CONFLICT DO NOTHING").run(call.id);
      if (!inserted.changes) return;
      db.prepare(`INSERT INTO alerts(id,elder_id,call_id,type,detail,created_at)
        VALUES(?,?,?,'missed_checkin','Three check-in attempts without a human answer',?) ON CONFLICT(id) DO NOTHING`)
        .run('alt_missed_'+call.id,call.elder_id,call.id,now.toISOString());
      const recipient = db.prepare(`SELECT phone FROM family_contacts WHERE elder_id=? AND priority=1
        AND nullif(trim(verified_at),'') IS NOT NULL ORDER BY id LIMIT 1`).get(call.elder_id);
      if (!recipient) db.prepare("UPDATE missed_checkin_sms SET status='no_verified_contact' WHERE call_id=?").run(call.id);
      return recipient;
    }).immediate();
    if (!contact) continue;
    let message;
    try {
      message = await send({to:contact.phone,body:'Saathi could not reach '+call.name+' after three check-in attempts. Please check in with them.'});
    } catch (error) {
      if (error.status===429) db.prepare('DELETE FROM missed_checkin_sms WHERE call_id=?').run(call.id);
      else db.prepare("UPDATE missed_checkin_sms SET status='unconfirmed' WHERE call_id=?").run(call.id);
      continue;
    }
    db.prepare("UPDATE missed_checkin_sms SET status='submitted',message_sid=? WHERE call_id=?").run(message.sid,call.id);
  }
}
