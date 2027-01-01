import { randomUUID } from 'node:crypto';
import twilio from 'twilio';
import { runRetries, sendMissedAlerts } from './checkinRetries.js';
import { openDatabase } from '../memory/db.js';

const terminal = new Set(['completed','busy','failed','canceled','no-answer','voicemail']);
const progress = ['queued','initiated','ringing','in-progress'];
const machines = new Set(['machine_end_beep','machine_end_silence','machine_end_other']);

function localClock(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-GB', {timeZone,year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(date);
  const {year,month,day,hour,minute} = Object.fromEntries(parts.map(p=>[p.type,p.value]));
  return {day:year+'-'+month+'-'+day, time:hour+':'+minute};
}

// The daily claim exists before Twilio sees the request, including when an
// HTTP callback arrives before calls.create resolves or the response is lost.
export async function runCheckins(db, dial, {host,from,sendSms}, now = new Date()) {
  const elders = db.prepare('SELECT id,phone,timezone,checkin_time FROM elders WHERE checkin_time IS NOT NULL').all();
  for (const elder of elders) {
    const local = localClock(now,elder.timezone);
    if (local.time !== elder.checkin_time) continue;
    const id = 'call_'+randomUUID();
    const claimed = db.transaction(()=>{
      if (db.prepare('SELECT 1 FROM daily_checkins WHERE elder_id=? AND local_date=?').get(elder.id,local.day)) return false;
      db.prepare("INSERT INTO calls(id,elder_id,direction,status,started_at) VALUES(?,?,'outbound-checkin','queued',?)")
        .run(id,elder.id,now.toISOString());
      db.prepare('INSERT INTO daily_checkins(elder_id,local_date,call_id) VALUES(?,?,?)').run(elder.id,local.day,id);
      return true;
    }).immediate();
    if (!claimed) continue;
    await dialAttempt(id,elder.phone);
  }
  await runRetries(db,now,dialAttempt);
  if (sendSms) await sendMissedAlerts(db,now,sendSms);

  async function dialAttempt(id,phone) {
    const hook = path => 'https://'+host+'/voice/'+path+'?checkin='+id;
    try {
      const call = await dial({to:phone,from,url:hook('checkin-answer'),method:'POST',
        statusCallback:hook('call-status'),statusCallbackMethod:'POST',
        statusCallbackEvent:['initiated','ringing','answered','completed'],
        machineDetection:'DetectMessageEnd',asyncAmd:'true',asyncAmdStatusCallback:hook('amd'),
        asyncAmdStatusCallbackMethod:'POST',timeLimit:300});
      bindCall(db,id,call.sid);
    } catch (error) {
      // Never blindly redial an ambiguous create request.
      const status = error.status >= 400 && error.status < 500 ? 'failed' : 'unconfirmed';
      db.prepare("UPDATE calls SET status=? WHERE id=? AND call_sid IS NULL").run(status,id);
      console.warn('[jobs] check-in submission unresolved',{callId:id});
    }
  }
}

function bindCall(db,id,sid) {
  if (typeof id!=='string' || typeof sid!=='string' || !sid) return null;
  return db.prepare(`UPDATE calls SET call_sid=? WHERE id=? AND (call_sid IS NULL OR call_sid=?)
    AND (EXISTS(SELECT 1 FROM daily_checkins WHERE call_id=calls.id) OR EXISTS(SELECT 1 FROM checkin_retries WHERE call_id=calls.id)) RETURNING *`).get(sid,id,sid);
}

export function checkinCallback(db, kind, id, body) {
  return db.transaction(()=>{
    const call = bindCall(db,id,body.CallSid);
    if (!call) return null;
    if (kind === 'call-status') {
      const status = body.CallStatus;
      if (!terminal.has(call.status) && (terminal.has(status) || progress.indexOf(status)>progress.indexOf(call.status))) {
        db.prepare('UPDATE calls SET status=? WHERE id=?').run(status,id);
      }
    } else if (kind === 'amd' && !call.answered_by) {
      const answer = body.AnsweredBy;
      if (machines.has(answer) || ['human','fax','unknown'].includes(answer)) {
        db.prepare('UPDATE calls SET answered_by=?,status=? WHERE id=?')
          .run(answer,machines.has(answer)?'voicemail':call.status,id);
      }
    }
    return call;
  }).immediate();
}

export function answerCheckin(call) {
  const response = new twilio.twiml.VoiceResponse();
  if (call.answered_by === 'human') {
    response.redirect({method:'POST'},'/voice/outbound-twiml?elderId='+encodeURIComponent(call.elder_id));
  } else if (machines.has(call.answered_by)) {
    response.say('Hello, this is Saathi calling for a daily check-in. Goodbye.');
    response.hangup();
  } else if (call.answered_by || terminal.has(call.status)) {
    response.hangup();
  } else {
    // Await async detection before speaking a personal greeting to a mailbox.
    response.pause({length:1});
    response.redirect({method:'POST'},'/voice/checkin-answer?checkin='+encodeURIComponent(call.id));
  }
  return response.toString();
}

export function startCheckins() {
  const {PUBLIC_HOST:host,TWILIO_NUMBER:from,TWILIO_ACCOUNT_SID:accountSid,TWILIO_AUTH_TOKEN:token,
    TWILIO_API_KEY:key,TWILIO_API_SECRET:secret} = process.env;
  if (!host || !from || !accountSid || !token || (key && !secret)) return;
  const client = key ? twilio(key,secret,{accountSid}) : twilio(accountSid,token);
  let running=false;
  async function tick() {
    if (running) return;
    running=true;
    let db;
    try {
      db=openDatabase();
      await runCheckins(db,opts=>client.calls.create(opts),{host,from,
        sendSms:msg=>client.messages.create({...msg,from})});
    } catch { console.warn('[jobs] check-in scheduler unavailable'); }
    finally { db?.close(); running=false; }
  }
  void tick();
  setInterval(tick,15000).unref();
}
