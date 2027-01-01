import { letterTransport } from './letterDelivery.js';
import { randomUUID } from 'node:crypto';
import { openDatabase } from '../memory/db.js';
import { encryptField, decryptField } from '../memory/crypto.js';

function weekOf(date, timezone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const {year, month, day} = Object.fromEntries(parts.map(p => [p.type, p.value]));
  const monday = new Date(Date.UTC(+year, +month-1, +day));
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay()+6)%7);
  return monday.toISOString().slice(0,10);
}

// Only closed local weeks are eligible. The selection and links share a
// transaction so overlapping jobs cannot create two letters from one story.
export function generateWeeklyLetters(db, now=new Date()) {
  const elders = db.prepare(`SELECT DISTINCT e.id,e.name,e.timezone FROM elders e JOIN stories s
    ON s.elder_id=e.id WHERE s.included_in_letter_id IS NULL`).all();
  const select = db.prepare(`SELECT id,text,created_at FROM stories WHERE elder_id=?
    AND included_in_letter_id IS NULL ORDER BY created_at,id`);
  const insert = db.prepare('INSERT INTO letters(id,elder_id,week_start,body) VALUES(?,?,?,?)');
  const link = db.prepare('UPDATE stories SET included_in_letter_id=? WHERE id=? AND elder_id=?');
  const writeWeeks = db.transaction(elder => {
    const currentWeek = weekOf(now, elder.timezone);
    const weeks = Map.groupBy(select.all(elder.id), row => weekOf(new Date(row.created_at),elder.timezone));
    let count = 0;
    for (const [week,rows] of weeks) {
      if (week >= currentWeek) continue;
      const excerpts = rows.map(r => decryptField(r.text));
      const body = ['Dear family,', elder.name+' shared these memories this week:', ...excerpts,
        'With warmth,\nSaathi'].join('\n\n');
      const id = 'letter_'+randomUUID();
      insert.run(id,elder.id,week,encryptField(body));
      for (const row of rows) link.run(id,row.id,elder.id);
      count++;
    }
    return count;
  });
  let generated = 0;
  for (const elder of elders) generated += writeWeeks.immediate(elder);
  return generated;
}

export function startMemoryLetters() {
  const deliver = letterTransport();
  let running = false;
  async function tick() {
    if (running) return;
    running = true;
    let db;
    try {
      db = openDatabase();
      generateWeeklyLetters(db);
      if (deliver) await deliver(db);
    } catch { console.warn('[jobs] Memory Letter job unavailable'); }
    finally { db?.close(); running=false; }
  }
  tick();
  setInterval(tick, 60*60000).unref();
}
