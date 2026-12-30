import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { openDatabase } from '../src/memory/db.js';
import { runCheckins, checkinCallback } from '../src/jobs/checkin.js';
import { drainSummaries } from '../src/memory/summarise.js';
import { encryptField,decryptField } from '../src/memory/crypto.js';

test('check-ins retry at 15 and 30 minutes across midnight; only verified priority family receive an alert',async()=>{
  const db=openDatabase(':memory:');
  try {
    const calls=[], sms=[];
    for (const elder of ['Miss','Human','Unverified']) {
      db.prepare("INSERT INTO elders(id,name,phone,timezone,checkin_time,created_at) VALUES(?,?,?,'UTC','23:45','2026-12-30')").run(elder,elder,elder);
      for (const [suffix,priority,verified] of [['family',1,elder==='Unverified'?null:'2026-12-01'],['secondary',2,'2026-12-01']]) {
        const id=elder+suffix;
        db.prepare('INSERT INTO family_contacts(id,elder_id,name,phone,priority,verified_at) VALUES(?,?,?,?,?,?)').run(id,elder,id,id,priority,verified);
      }
    }
    const start=Date.parse('2026-12-30T23:45:00Z');
    const tick=minutes=>runCheckins(db,async opts=>{
      const id=new URL(opts.url).searchParams.get('checkin');
      const sid='CA'+id;
      calls.push({elder:opts.to,id,sid});
      return {sid};
    },{host:'test.invalid',from:'Saathi',sendSms:async msg=>{sms.push(msg);return {sid:'SMdemo'};}},new Date(start+minutes*60000));
    const status=(c,result)=>checkinCallback(db,'call-status',c.id,{CallSid:c.sid,CallStatus:result});
    const amd=(c,result)=>checkinCallback(db,'amd',c.id,{CallSid:c.sid,AnsweredBy:result});
    await tick(0);
    for(const c of calls) status(c,'no-answer');
    await tick(14);
    assert.equal(calls.length,3);
    await Promise.all([tick(15),tick(15)]);
    assert.equal(calls.length,6);
    for(const c of calls.slice(3)) {
      amd(c,c.elder==='Human'?'human':'machine_end_beep');
      status(c,'completed');
    }
    await tick(29);
    assert.equal(calls.length,6);
    await tick(30);
    assert.deepEqual(calls.slice(6).map(c=>c.elder).sort(),['Miss','Unverified']);
    assert.equal(sms.length,0);
    for(const c of calls.slice(6)) {status(c,'busy');status(c,'busy');}
    await Promise.all([tick(31),tick(31)]);
    await tick(45);
    assert.equal(calls.length,8);
    assert.deepEqual(sms.map(m=>m.to),['Missfamily']);
    assert.deepEqual(db.prepare("SELECT elder_id FROM alerts WHERE type='missed_checkin' ORDER BY elder_id").pluck().all(),['Miss','Unverified']);
  } finally {db.close();}
});

test('summary worker purges expired transcripts before processing and clears fresh text only on success',async()=>{
  process.env.DATA_ENCRYPTION_KEY=randomBytes(32).toString('base64');
  const db=openDatabase(':memory:');
  try {
    const now=Date.parse('2026-12-30T12:00:00Z');
    db.prepare("INSERT INTO elders(id,name,phone,created_at) VALUES('e','Demo','demo','2026-12-01')").run();
    for(const [id,age] of [['expired',8*86400000],['boundary',7*86400000],['fresh',7*86400000-1],['ok',30000]]) {
      const date=new Date(now-age).toISOString();
      db.prepare("INSERT INTO calls(id,elder_id,direction,status,started_at,ended_at,transcript) VALUES(?,'e','inbound','completed',?,?,?)")
        .run(id,date,date,encryptField(JSON.stringify([{content:id}])));
    }
    const processed=[];
    await drainSummaries(db,now,async ([turn])=>{
      processed.push(turn.content);
      if(turn.content==='fresh') throw Error('offline');
      return {summary:'Finished.',facts:[],mood:'ok'};
    });
    assert.deepEqual(processed,['fresh','ok']);
    assert.deepEqual(db.prepare('SELECT id FROM calls WHERE transcript IS NOT NULL').pluck().all(),['fresh']);
    assert.equal(decryptField(db.prepare("SELECT summary FROM call_summaries WHERE call_id='ok'").pluck().get()),'Finished.');
  } finally {db.close();}
});
