import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import twilio from 'twilio';
import { openDatabase } from '../src/memory/db.js';
import { createServer } from '../src/server.js';
import { runCheckins } from '../src/jobs/checkin.js';

test('local schedules dial once and signed callbacks distinguish human, voicemail and unanswered calls',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'saathi-checkins-'));
  process.env.DATABASE_PATH=join(dir,'test.db');
  process.env.PUBLIC_HOST='example.test';
  process.env.TWILIO_AUTH_TOKEN='test-token';
  process.env.SKIP_TWILIO_SIGNATURE='false';
  const db=openDatabase();
  const server=createServer();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  try {
    const add=db.prepare('INSERT INTO elders(id,name,phone,timezone,checkin_time,created_at) VALUES(?,?,?,?,?,?)');
    for (const [name,zone,time] of [['Kamala','Asia/Kolkata','08:00'],['Ramesh','America/New_York','08:00'],
      ['Busy','Asia/Kolkata','09:00'],['Off','Asia/Kolkata',null]]) add.run(name,name,name,zone,time,'2026-12-01');
    const calls=new Map();
    async function post(url,fields,signed=true) {
      const parsed=new URL(url);
      const headers={'content-type':'application/x-www-form-urlencoded'};
      if (signed) headers['X-Twilio-Signature']=twilio.getExpectedTwilioSignature('test-token',url,fields);
      return fetch('http://127.0.0.1:'+server.address().port+parsed.pathname+parsed.search,{
        method:'POST',headers,body:new URLSearchParams(fields)
      });
    }
    async function dial(options) {
      assert.ok(!calls.has(options.to));
      calls.set(options.to,options);
      assert.equal(options.asyncAmd,'true');
      assert.equal(options.machineDetection,'DetectMessageEnd');
      const sid='CA-'+options.to;
      // Twilio may callback before its create response reaches the scheduler.
      assert.equal((await post(options.statusCallback,{CallSid:sid,CallStatus:'ringing'})).status,204);
      return {sid};
    }
    const tick=time=>runCheckins(db,dial,{host:'example.test',from:'test-number'},new Date('2026-12-29T'+time+'Z'));
    await tick('02:29:00');
    assert.equal(calls.size,0);
    await Promise.all([tick('02:30:00'),tick('02:30:15')]);
    assert.deepEqual([...calls.keys()],['Kamala']);
    await tick('03:30:00');
    await tick('13:00:00');
    assert.deepEqual([...calls.keys()],['Kamala','Busy','Ramesh']);
    const row=name=>db.prepare('SELECT * FROM calls WHERE elder_id=?').get(name);
    for (const [name,answer] of [['Kamala','human'],['Ramesh','machine_end_beep']]) {
      const options=calls.get(name);
      const CallSid='CA-'+name;
      assert.match(await (await post(options.url,{CallSid})).text(),/<Pause/);
      assert.equal((await post(options.asyncAmdStatusCallback,{CallSid,AnsweredBy:answer},false)).status,403);
      assert.equal(row(name).answered_by,null);
      assert.equal((await post(options.asyncAmdStatusCallback,{CallSid,AnsweredBy:answer})).status,204);
      const xml=await (await post(options.url,{CallSid})).text();
      if (answer==='human') assert.match(xml,/outbound-twiml\?elderId=Kamala/);
      else { assert.match(xml,/<Say>/); assert.doesNotMatch(xml,/Ramesh|outbound-twiml/); }
      await post(options.statusCallback,{CallSid,CallStatus:'completed'});
      await post(options.statusCallback,{CallSid,CallStatus:'ringing'});
      assert.equal(row(name).answered_by,answer);
      assert.equal(row(name).status,answer==='human'?'completed':'voicemail');
    }
    await post(calls.get('Busy').statusCallback,{CallSid:'CA-Busy',CallStatus:'no-answer'});
    assert.equal(row('Busy').status,'no-answer');
    assert.equal(row('Off'),undefined);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(dir,{recursive:true,force:true});
  }
});
