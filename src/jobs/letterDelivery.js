import { randomUUID } from 'node:crypto';
import express from 'express';
import twilio from 'twilio';
import { openDatabase } from '../memory/db.js';
import { decryptField } from '../memory/crypto.js';
import { twilioWebhook } from '../shared/twilioAuth.js';

const eligible = `f.elder_id=l.elder_id AND f.gets_memory_letter=1
  AND nullif(trim(f.verified_at),'') IS NOT NULL`;

function chunks(body) {
  // Leave room for sequence labels and pairs of UTF-16 code units.
  const parts = body.match(/[\s\S]{1,700}/gu) || [];
  return parts.map((part,i) => parts.length===1 ? part : '('+(i+1)+'/'+parts.length+') '+part);
}

export async function deliverLetters(db, send, {smsFrom, whatsappFrom, publicHost}) {
  if (!smsFrom) return;
  const recipients = db.prepare(`SELECT l.id AS letterId,f.id AS contactId FROM letters l
    JOIN family_contacts f ON ${eligible} WHERE l.sent_at IS NULL OR EXISTS
    (SELECT 1 FROM letter_deliveries d WHERE d.letter_id=l.id AND d.contact_id=f.id AND d.status='retry')`).all();
  for (const {letterId,contactId} of recipients) {
    const lookup = db.prepare(`SELECT l.body,f.phone,f.letter_channel FROM letters l
      JOIN family_contacts f ON ${eligible} WHERE l.id=? AND f.id=?`);
    const recipient = lookup.get(letterId,contactId);
    if (!recipient) continue;
    let parts;
    try { parts = chunks(decryptField(recipient.body)); }
    catch { console.warn('[jobs] unreadable letter',{letterId}); continue; }
    for (const [part,body] of parts.entries()) {
      const claim = db.transaction(()=>{
        const current = lookup.get(letterId,contactId);
        if (!current || current.phone !== recipient.phone) return;
        const old = db.prepare('SELECT * FROM letter_deliveries WHERE letter_id=? AND contact_id=? AND part=?').get(letterId,contactId,part);
        if (old && old.status!=='retry') return;
        const channel = old?.channel ?? (current.letter_channel==='whatsapp' && whatsappFrom ? 'whatsapp' : 'sms');
        const token = randomUUID();
        db.prepare(`INSERT INTO letter_deliveries(letter_id,contact_id,part,channel,token,status)
          VALUES(?,?,?,?,?,'pending') ON CONFLICT(letter_id,contact_id,part) DO UPDATE SET
          channel=excluded.channel,token=excluded.token,status='pending',message_sid=NULL`)
          .run(letterId,contactId,part,channel,token);
        return {channel,token,phone:current.phone};
      }).immediate();
      if (!claim) continue;
      const {channel,token,phone} = claim;
      try {
        const message = await send({
          from:channel==='sms'?smsFrom:whatsappFrom,
          to:channel==='sms'?phone:'whatsapp:'+phone,body,
          ...(publicHost ? {statusCallback:'https://'+publicHost+'/sms/letter-status?attempt='+token} : {}),
        });
        db.prepare(`UPDATE letter_deliveries SET status='submitted',message_sid=?
          WHERE token=? AND status='pending'`).run(message.sid,token);
      } catch (error) {
        // An ambiguous network failure may follow acceptance. Never resend it automatically.
        const rejected = error.status>=400 && error.status<500;
        const fallback = rejected && channel==='whatsapp' && error.status!==429 && error.code!==21610;
        const status = fallback || error.status===429 ? 'retry' : rejected ? 'failed' : 'unconfirmed';
        db.prepare("UPDATE letter_deliveries SET channel=?,status=? WHERE token=? AND status='pending'")
          .run(fallback?'sms':channel,status,token);
        break;
      }
    }
    // sent_at means submitted to the transport for every currently eligible recipient.
    db.prepare(`UPDATE letters AS l SET sent_at=coalesce(sent_at,?) WHERE id=? AND EXISTS
      (SELECT 1 FROM family_contacts f WHERE ${eligible}) AND NOT EXISTS
      (SELECT 1 FROM family_contacts f WHERE ${eligible} AND
      (SELECT count(*) FROM letter_deliveries d WHERE d.contact_id=f.id AND d.letter_id=l.id
       AND d.status IN ('submitted','delivered')) < ?)`).run(new Date().toISOString(),letterId,parts.length);
  }
}

export function recordLetterStatus(db,token,{MessageSid,MessageStatus,ErrorCode}) {
  const d = db.prepare('SELECT * FROM letter_deliveries WHERE token=?').get(token);
  if (!d || !MessageSid || (d.message_sid && d.message_sid!==MessageSid) ||
      !['pending','submitted','unconfirmed'].includes(d.status)) return;
  const success = ['delivered','read'].includes(MessageStatus);
  if (!success && !['failed','undelivered'].includes(MessageStatus)) return;
  const fallback = !success && d.channel==='whatsapp' && String(ErrorCode)!=='21610';
  db.prepare('UPDATE letter_deliveries SET status=?,channel=?,message_sid=? WHERE token=?')
    .run(success?'delivered':fallback?'retry':'failed',fallback?'sms':d.channel,MessageSid,token);
}

export const letterCallbacks = express.Router();
letterCallbacks.post('/letter-status', express.urlencoded({extended:false}),twilioWebhook(),(req,res)=>{
  if (typeof req.query.attempt!=='string') return res.sendStatus(400);
  const db=openDatabase();
  try { recordLetterStatus(db,req.query.attempt,req.body); res.sendStatus(204); }
  finally { db.close(); }
});

export function letterTransport() {
  const {TWILIO_ACCOUNT_SID:accountSid,TWILIO_API_KEY:key,TWILIO_API_SECRET:secret,
    TWILIO_AUTH_TOKEN:auth,TWILIO_NUMBER:smsFrom,TWILIO_WHATSAPP_FROM:whatsappFrom,PUBLIC_HOST:publicHost} = process.env;
  if (!accountSid || !smsFrom || !(key ? secret : auth)) return;
  const client=key ? twilio(key,secret,{accountSid}) : twilio(accountSid,auth);
  return db=>deliverLetters(db,msg=>client.messages.create(msg),{smsFrom,whatsappFrom,publicHost});
}
