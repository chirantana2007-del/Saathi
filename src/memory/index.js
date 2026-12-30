import { randomUUID } from 'node:crypto';
import { openDatabase } from './db.js';
import { decryptField, encryptField } from './crypto.js';
import { summaryQueue } from './summarise.js';

let db;
let wake;
function database() {
  if (!db) { db = openDatabase(); wake = summaryQueue(db); }
  return db;
}
export function startMemoryMaintenance() { database(); }
const now = () => new Date().toISOString();
const one = (sql,...args) => database().prepare(sql).get(...args);
const all = (sql,...args) => database().prepare(sql).all(...args);
const run = (sql,...args) => database().prepare(sql).run(...args);

function localTime(date,timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB',{ timeZone, year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',timeZoneName:'longOffset'
  }).formatToParts(date).map(p=>[p.type,p.value]));
  return parts.year+'-'+parts.month+'-'+parts.day+'T'+parts.hour+':'+parts.minute+':'+parts.second+(parts.timeZoneName.slice(3)||'+00:00');
}
const elderFields = 'id,name,preferred_name AS preferredName,timezone,preferred_lang AS preferredLang,profile_notes AS profileNotes';
function profile(row) {
  if (!row) return null;
  if (row.profileNotes) row.profileNotes = decryptField(row.profileNotes);
  return row;
}
export async function getElderByPhone(phone) {
  let digits = String(phone??'').replace(/[\s()+.-]/g,'').replace(/^00/,'');
  if (/^\d{10}$/.test(digits)) digits='91'+digits;
  return profile(one('SELECT '+elderFields+',phone FROM elders WHERE phone=?','+'+digits));
}
export async function getCallContext(elderId,{now:date=new Date()}={}) {
  const elder = profile(one('SELECT '+elderFields+' FROM elders WHERE id=?',elderId));
  if (!elder) return null;
  const localNow=localTime(date,elder.timezone);
  const family=all('SELECT id,name,relation FROM family_contacts WHERE elder_id=? ORDER BY priority',elderId);
  const facts=all('SELECT id,fact,category FROM memories WHERE elder_id=? ORDER BY importance DESC,last_used_at DESC,created_at DESC LIMIT 12',elderId)
    .map(f=>({...f,fact:decryptField(f.fact)}));
  const recentSummaries=all('SELECT created_at,summary,mood FROM call_summaries WHERE elder_id=? ORDER BY created_at DESC LIMIT 3',elderId)
    .map(s=>({date:localTime(new Date(s.created_at),elder.timezone).slice(0,10),summary:decryptField(s.summary),mood:s.mood}));
  const medsDueToday=all(`SELECT m.id AS medicationId,coalesce(m.friendly_name,m.name) AS friendlyName,t.value AS slot,
    coalesce(l.status,'unknown') AS status FROM medications m JOIN json_each(m.times) t
    LEFT JOIN med_logs l ON l.medication_id=m.id AND l.slot=t.value AND l.local_date=?
    WHERE m.elder_id=? AND m.active=1 ORDER BY slot`,localNow.slice(0,10),elderId);
  return {elder,family,facts,recentSummaries,medsDueToday,localNow};
}
export async function getEmergencyContacts(elderId) {
  return all('SELECT id,name,relation,phone,priority FROM family_contacts WHERE elder_id=? ORDER BY priority',elderId);
}
export async function startCall({callSid,elderId,direction}) {
  run(`INSERT INTO calls(id,call_sid,elder_id,direction,status,started_at) VALUES(?,?,?,?, 'in-progress',?)
    ON CONFLICT(call_sid) DO NOTHING`,'call_'+randomUUID(),callSid,elderId??null,direction,now());
  return one('SELECT id AS callId FROM calls WHERE call_sid=?',callSid);
}
export async function endCall({callSid,status,transcript,languages}) {
  const call=one('SELECT elder_id FROM calls WHERE call_sid=? AND ended_at IS NULL',callSid);
  if (!call) return;
  const pending=call.elder_id && transcript?.length ? encryptField(JSON.stringify(transcript)) : null;
  run('UPDATE calls SET status=?,ended_at=?,languages=?,transcript=? WHERE call_sid=? AND ended_at IS NULL',
    status,now(),JSON.stringify(languages??[]),pending,callSid);
  if (pending) wake();
}
function callFor(elderId,callSid) {
  if (!callSid) return null;
  const call = one('SELECT id FROM calls WHERE call_sid=? AND elder_id=?',callSid,elderId);
  if (!call) throw new Error('Call does not belong to elder');
  return call.id;
}
export async function logMedicine({elderId,medicationId,slot,status,callSid}) {
  const med=one('SELECT times,timezone FROM medications JOIN elders ON elders.id=elder_id WHERE medications.id=? AND elder_id=? AND active=1',medicationId,elderId);
  if (!med || !JSON.parse(med.times).includes(slot)) return;
  if (!['taken','skipped'].includes(status)) throw new Error('Unknown medicine status');
  run(`INSERT INTO med_logs(id,medication_id,elder_id,local_date,slot,status,call_id,logged_at) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(medication_id,local_date,slot) DO UPDATE SET status=excluded.status,logged_at=excluded.logged_at,call_id=excluded.call_id`,
    'log_'+randomUUID(),medicationId,elderId,localTime(new Date(),med.timezone).slice(0,10),slot,status,callFor(elderId,callSid),now());
}
export async function logMood({elderId,callSid,mood}) {
  const id=callFor(elderId,callSid);
  if (id) run(`INSERT INTO call_summaries(call_id,elder_id,summary,mood,created_at) VALUES(?,?,?,?,?)
    ON CONFLICT(call_id) DO UPDATE SET mood=excluded.mood`,id,elderId,encryptField(''),mood,now());
}
const exists = id => one('SELECT id FROM elders WHERE id=?',id);
export async function saveStory({elderId,callSid,title,text,lang}) {
  if (!exists(elderId)) return null;
  const storyId='sty_'+randomUUID();
  run('INSERT INTO stories(id,elder_id,call_id,title,text,lang,created_at) VALUES(?,?,?,?,?,?,?)',
    storyId,elderId,callFor(elderId,callSid),title??null,encryptField(text),lang??null,now());
  return {storyId};
}
export async function saveFact({elderId,callSid,fact,category='other',importance=3}) {
  if (!exists(elderId)) return null;
  const memoryId='mem_'+randomUUID();
  run('INSERT INTO memories(id,elder_id,source_call_id,fact,category,importance,created_at) VALUES(?,?,?,?,?,?,?)',
    memoryId,elderId,callFor(elderId,callSid),encryptField(fact),category,importance,now());
  return {memoryId};
}
export async function createAlert({elderId,callSid,type,detail}) {
  if (!exists(elderId)) return null;
  const alertId='alt_'+randomUUID();
  run('INSERT INTO alerts(id,elder_id,call_id,type,detail,created_at) VALUES(?,?,?,?,?,?)',
    alertId,elderId,callFor(elderId,callSid),type,detail??null,now());
  return {alertId};
}
export async function updateAlert({alertId,status}) {
  run('UPDATE alerts SET status=?,resolved_at=? WHERE id=?',status,status==='resolved'?now():null,alertId);
}
export async function purgeOldTranscripts(olderThanDays=7) {
  return run('UPDATE calls SET transcript=NULL WHERE transcript IS NOT NULL AND ended_at<=?',
    new Date(Date.now()-olderThanDays*86400000).toISOString()).changes;
}
export async function deleteElderData(elderId) {
  return database().transaction(()=>{
    let deletedRows=0;
    for (const table of ['med_logs','stories','memories','call_summaries','alerts','letters','medications','family_contacts','calls'])
      deletedRows+=run('DELETE FROM '+table+' WHERE elder_id=?',elderId).changes;
    deletedRows+=run('DELETE FROM elders WHERE id=?',elderId).changes;
    return {deletedRows};
  })();
}

export function closeDatabase() {
  wake?.stop();
  db?.close();
  db = null;
  wake = null;
}
