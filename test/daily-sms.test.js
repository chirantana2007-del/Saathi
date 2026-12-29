import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { openDatabase } from '../src/memory/db.js';
import { encryptField } from '../src/memory/crypto.js';
import { sendDailySummaries } from '../src/jobs/dailySms.js';

test('nightly summaries check verification and preferences immediately before each send', async () => {
  process.env.DATA_ENCRYPTION_KEY = randomBytes(32).toString('base64');
  const db = openDatabase(':memory:');
  try {
    const date = '2026-12-28';
    const at = new Date(date+'T15:30:00Z'); // 21:00 in Kolkata
    const elder = db.prepare('INSERT INTO elders(id,name,phone,created_at) VALUES(?,?,?,?)');
    const contact = db.prepare('INSERT INTO family_contacts(id,elder_id,name,phone,verified_at,gets_daily_sms) VALUES(?,?,?,?,?,?)');
    const call = db.prepare("INSERT INTO calls(id,elder_id,direction,status,started_at) VALUES(?,?,'inbound','completed',?)");
    const summary = db.prepare('INSERT INTO call_summaries(call_id,elder_id,summary,mood,created_at) VALUES(?,?,?,?,?)');
    for (const [id,name] of [['K','Kamala'],['R','Ramesh']]) {
      elder.run(id,name,'elder-'+id,at.toISOString());
      call.run('call-'+id,id,at.toISOString());
      summary.run('call-'+id,id,encryptField('Story from '+name),id==='K'?'happy':'ok',at.toISOString());
    }
    for (const [id,owner,verified,optedIn] of [
      ['verified','K',date,1],['unknown','K',null,1],['blank','K','',1],['disabled','K',date,0],
      ['other','R',date,1],['changed','K',date,1],
    ]) contact.run(id,owner,'Family',id,verified,optedIn);
    db.prepare("UPDATE family_contacts SET phone='replacement' WHERE id='changed'").run();
    db.prepare("INSERT INTO medications(id,elder_id,name,times) VALUES('med','K','BP tablet','[]')").run();
    db.prepare("INSERT INTO med_logs(id,medication_id,elder_id,local_date,slot,status,logged_at) VALUES('log','med','K',?,'08:00','taken',?)").run(date,at.toISOString());
    const sent = new Map();
    const send = async ({to,body}) => {
      assert.ok(!sent.has(to),'duplicate delivery');
      sent.set(to,body);
      return {sid:'SM-'+to};
    };
    await sendDailySummaries(db,send,new Date(at.getTime()-60000));
    assert.equal(sent.size,0);
    await Promise.all([sendDailySummaries(db,send,at),sendDailySummaries(db,send,at)]);
    await sendDailySummaries(db,send,at);
    assert.deepEqual([...sent.keys()].sort(),['other','verified']);
    assert.match(sent.get('verified'),/Mood: happy.*08:00 BP tablet: taken.*Story from Kamala/);
    assert.match(sent.get('other'),/Mood: ok.*Story from Ramesh/);
    assert.doesNotMatch(sent.get('other'),/Kamala|BP tablet/);
    assert.equal(db.prepare("SELECT count(*) FROM daily_sms WHERE status='submitted'").pluck().get(),2);
  } finally { db.close(); }
});
