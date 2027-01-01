import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { openDatabase } from '../src/memory/db.js';
import { encryptField } from '../src/memory/crypto.js';
import { generateWeeklyLetters } from '../src/jobs/memoryLetter.js';
import { deliverLetters, recordLetterStatus } from '../src/jobs/letterDelivery.js';

test('each verified family gets only its own letter; failed Sandbox delivery falls back to SMS once', async()=>{
  process.env.DATA_ENCRYPTION_KEY=randomBytes(32).toString('base64');
  const db=openDatabase(':memory:');
  try {
    const addContact=db.prepare(`INSERT INTO family_contacts(id,elder_id,name,phone,priority,
      gets_daily_sms,gets_memory_letter,verified_at,letter_channel) VALUES(?,?,?,?,1,0,?,?,?)`);
    for (const [elder,story] of [['Kamala','Guava trees.'],['Ramesh','Cricket at the station.']]) {
      db.prepare("INSERT INTO elders(id,name,phone,created_at) VALUES(?,?,?,'2026-12-28')").run(elder,elder,'demo-'+elder);
      db.prepare("INSERT INTO stories(id,elder_id,text,created_at) VALUES(?,?,?,'2026-12-28T12:00:00Z')").run('story-'+elder,elder,encryptField(story));
    }
    for (const [id,elder,on,verified,channel] of [
      ['Priya','Kamala',1,'2026-12-28','sms'],['Meera','Kamala',1,'2026-12-28','sms'],
      ['Arjun','Ramesh',1,'2026-12-28','whatsapp'],['Unknown','Kamala',1,null,'sms'],
      ['Disabled','Ramesh',0,'2026-12-28','sms'],
    ]) addContact.run(id,elder,id,id,on,verified,channel);
    assert.equal(generateWeeklyLetters(db,new Date('2027-01-05')),2);
    const messages=[];
    const run=()=>deliverLetters(db,async msg=>{
      messages.push(msg);
      return {sid:'SM-'+msg.to};
    },{smsFrom:'sms-test',whatsappFrom:'whatsapp:sandbox',publicHost:'example.test'});
    await Promise.all([run(),run()]);
    assert.deepEqual(messages.map(m=>m.to).sort(),['Meera','Priya','whatsapp:Arjun']);
    for (const msg of messages) {
      if (msg.to.includes('Arjun')) {
        assert.match(msg.body,/Cricket/); assert.doesNotMatch(msg.body,/Kamala|Guava/);
        assert.equal(msg.from,'whatsapp:sandbox');
      } else {
        assert.match(msg.body,/Guava/); assert.doesNotMatch(msg.body,/Ramesh|Cricket/);
      }
    }
    const original=messages.find(m=>m.to==='whatsapp:Arjun');
    const token=new URL(original.statusCallback).searchParams.get('attempt');
    const failed={MessageSid:'SM-whatsapp:Arjun',MessageStatus:'undelivered',ErrorCode:'63016'};
    recordLetterStatus(db,token,failed);
    await run();
    recordLetterStatus(db,token,failed);
    await run();
    assert.equal(messages.length,4);
    assert.equal(messages[3].to,'Arjun');
    assert.equal(messages[3].from,'sms-test');
    assert.equal(messages[3].body,original.body);
    assert.equal(db.prepare('SELECT count(*) FROM letters WHERE sent_at IS NOT NULL').pluck().get(),2);
  } finally { db.close(); }
});
