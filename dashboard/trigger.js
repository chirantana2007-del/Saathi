import express from 'express';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { rateLimit } from 'express-rate-limit';
import twilio from 'twilio';
import { openDatabase } from '../src/memory/db.js';
import { buildRelayTwiml } from '../src/voice/twiml.js';

const hour = 3600000;
const hash = value => createHash('sha256').update(value).digest();
function settings() {
  const code = process.env.TRIGGER_CODE;
  const limit = Number(process.env.TRIGGER_MAX_CALLS_PER_HOUR ?? 3);
  const prefixes = (process.env.TRIGGER_ALLOWED_COUNTRIES ?? '+1,+91,+44').split(',').map(p=>p.trim());
  if (!code || !Number.isSafeInteger(limit) || limit<1 || !prefixes.every(p=>/^\+[1-9]\d{0,2}$/.test(p))) return null;
  return {code, limit, prefixes};
}

function twilioService() {
  const {TWILIO_ACCOUNT_SID:accountSid,TWILIO_API_KEY:key,TWILIO_API_SECRET:secret,
    TWILIO_AUTH_TOKEN:auth,TWILIO_NUMBER:from,TWILIO_VERIFY_SERVICE_SID:service,PUBLIC_HOST:host}=process.env;
  if (!accountSid || !auth || !from || !service || !host || (key && !secret)) return null;
  const client=key ? twilio(key,secret,{accountSid}) : twilio(accountSid,auth);
  const verify=client.verify.v2.services(service);
  return {
    send:phone=>verify.verifications.create({to:phone,channel:'sms'}),
    async check(sid,code) {
      try { return (await verify.verificationChecks.create({verificationSid:sid,code})).status==='approved'; }
      catch (error) { if (error.status===404) return false; throw error; }
    },
    dial:phone=>client.calls.create({to:phone,from,timeLimit:300,
      twiml:buildRelayTwiml({direction:'judge-demo',welcomeGreeting:'Namaste! This is Saathi. Welcome to our family demo.'})}),
  };
}

const startForm = '<section class="login"><h2>Try a demo call</h2><p>Verify your phone to receive a call from Saathi.</p><form method="post" action="/dashboard/judge/verify"><label for="access">Judge access code</label><input id="access" name="access" type="password" required><label for="phone">Your phone with country code</label><input id="phone" name="phone" type="tel" placeholder="+1…" autocomplete="tel" required><button>Send verification code</button></form></section>';

function limited(db, phone, limit, now) {
  const {total,matched}=db.prepare('SELECT count(*) AS total,count(CASE WHEN phone=? THEN 1 END) AS matched FROM judge_attempts WHERE called_at>?').get(phone,now-hour);
  return total>=limit || matched>0;
}

export function judgeRouter(page, serviceFactory=twilioService) {
  const router=express.Router();
  const show=(res,status,html)=>res.status(status).send(page('Judge demo',html));
  router.get('/',(_req,res)=>show(res,200,startForm));
  router.use(rateLimit({windowMs:10*60000,limit:30}));
  router.post('/verify',async(req,res)=>{
    const config=settings();
    const service=serviceFactory();
    if (!config || !service) return show(res,503,'<p>Demo calling is unavailable.</p>');
    const {access,phone:input}=req.body;
    if (typeof access!=='string' || !timingSafeEqual(hash(access),hash(config.code))) return show(res,403,'<p>Check your access code.</p>');
    const phone=typeof input==='string' ? input.replace(/[\s().-]/g,'') : '';
    if (!/^\+[1-9]\d{7,14}$/.test(phone) || !config.prefixes.some(p=>phone.startsWith(p))) return show(res,400,'<p>Enter a supported international phone number.</p>');
    const db=openDatabase();
    try {
      const token=randomBytes(32).toString('hex');
      const at=Date.now();
      const claimed=db.transaction(()=>{
        db.prepare('DELETE FROM judge_attempts WHERE created_at<=? AND coalesce(called_at,0)<=?').run(at-hour,at-hour);
        const counts=db.prepare('SELECT count(*) AS total,count(CASE WHEN phone=? THEN 1 END) AS matched FROM judge_attempts WHERE created_at>?').get(phone,at-hour);
        if (limited(db,phone,config.limit,at) || counts.matched>=3 || counts.total>=config.limit*5) return false;
        db.prepare('INSERT INTO judge_attempts(token,phone,created_at) VALUES(?,?,?)').run(hash(token).toString('hex'),phone,at);
        return true;
      }).immediate();
      if (!claimed) return show(res,429,'<p>The hourly demo limit has been reached.</p>');
      const verification=await service.send(phone);
      db.prepare('UPDATE judge_attempts SET verify_sid=? WHERE token=?').run(verification.sid,hash(token).toString('hex'));
      return show(res,200,'<section class="login"><h2>Verify your phone</h2><form method="post" action="/dashboard/judge/call"><input type="hidden" name="token" value="'+token+'"><label for="otp">Code from your SMS</label><input id="otp" name="otp" inputmode="numeric" autocomplete="one-time-code" required><button>Call me now</button></form></section>');
    } catch { return show(res,503,'<p>Could not start phone verification.</p>'); }
    finally {db.close();}
  });
  router.post('/call',async(req,res)=>{
    const config=settings();
    const service=serviceFactory();
    if (!config || !service) return show(res,503,'<p>Demo calling is unavailable.</p>');
    const {token,otp}=req.body;
    if (typeof token!=='string' || !/^[a-f0-9]{64}$/.test(token) || typeof otp!=='string' || !/^\d{4,10}$/.test(otp))
      return show(res,403,'<p>Invalid verification.</p>');
    const db=openDatabase();
    try {
      const key=hash(token).toString('hex');
      const row=db.prepare(`UPDATE judge_attempts SET checks=checks+1 WHERE token=? AND checks<5 AND called_at IS NULL
        AND verify_sid IS NOT NULL AND created_at>? RETURNING phone,verify_sid`).get(key,Date.now()-600000);
      if (!row || !config.prefixes.some(p=>row.phone.startsWith(p)) || !await service.check(row.verify_sid,otp))
        return show(res,403,'<p>Invalid or expired verification.</p>');
      const claimed=db.transaction(()=>{
        const at=Date.now();
        if (limited(db,row.phone,config.limit,at)) return false;
        return db.prepare('UPDATE judge_attempts SET called_at=? WHERE token=? AND called_at IS NULL AND created_at>?').run(at,key,at-600000).changes===1;
      }).immediate();
      if (!claimed) return show(res,429,'<p>The hourly demo limit has been reached.</p>');
      await service.dial(row.phone);
      return show(res,200,'<h1>Call requested</h1><p>Watch for a call from Saathi.</p>');
    } catch { return show(res,503,'<p>We could not confirm your call request.</p>'); }
    finally {db.close();}
  });
  return router;
}
