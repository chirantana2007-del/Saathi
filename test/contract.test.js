import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import Database from 'better-sqlite3';
import { processSummary } from '../src/memory/summarise.js';
import { encryptField } from '../src/memory/crypto.js';
import * as sql from '../src/memory/index.js';
import * as mock from '../src/memory/mock.js';
import { handleRelayConnection } from '../src/voice/relay.js';

const dir=mkdtempSync(join(tmpdir(),'saathi-contract-'));
process.env.DATABASE_PATH=join(dir,'test.db');
process.env.DATA_ENCRYPTION_KEY=randomBytes(32).toString('base64');
process.env.USE_MOCK_MEMORY='false';
execFileSync(process.execPath,['scripts/seed.js']);
after(()=>{sql.closeDatabase(); rmSync(dir,{recursive:true,force:true});});

for (const [name,mem] of [['mock',mock],['SQLite',sql]]) {
  test(name+' implements the shared caller and tool contract',async()=>{
    const elder=await mem.getElderByPhone('+91 (98765) 43210');
    const id=elder.id;
    assert.equal(await mem.getElderByPhone('missing'),null);
    assert.equal(await mem.getCallContext('missing'),null);
    const context=await mem.getCallContext(id,{now:new Date('2026-12-25T19:00:00Z')});
    assert.equal(context.localNow,'2026-12-26T00:30:00+05:30');
    assert.equal(context.elder.name,'Kamala');
    assert.ok(!JSON.stringify(context).includes('"phone"'));
    assert.equal((await mem.getEmergencyContacts(id))[0].name,'Priya');
    const call={elderId:id,callSid:'CA-contract',direction:'inbound'};
    assert.deepEqual(await mem.startCall(call),await mem.startCall(call));
    const dose=context.medsDueToday[0];
    await mem.logMedicine({...call,...dose,status:'taken'});
    assert.equal((await mem.getCallContext(id)).medsDueToday[0].status,'taken');
    await mem.logMood({...call,mood:'happy'});
    assert.ok((await mem.saveStory({...call,text:'A short story.',lang:'en-IN'})).storyId);
    const fact=await mem.saveFact({...call,fact:'Enjoys mangoes.'});
    assert.ok((await mem.getCallContext(id)).facts.some(f=>f.id===fact.memoryId));
    const alert=await mem.createAlert({...call,type:'dtmf_sos'});
    await mem.updateAlert({...alert,status:'resolved'});
    await mem.endCall({...call,status:'completed',transcript:[],languages:[]});
    assert.equal(await mem.purgeOldTranscripts(),0);
  });
}

test('Relay hangup queues a private summary and next call retrieves it',async()=>{
  const http=createServer(async(req,res)=>{
    let body='';
    for await (const chunk of req) body+=chunk;
    const request=JSON.parse(body);
    const containsSecret=body.includes('123456');
    const good=request.messages[0].content.includes('jasmine') && !containsSecret;
    res.writeHead(good?200:400,{'content-type':'application/json'});
    res.end(JSON.stringify({type:'message',role:'assistant',content:[{type:'text',text:JSON.stringify({
      summary:'Discussed the jasmine plant.',mood:'happy',facts:['Grows jasmine.']
    })}]}));
  });
  http.listen(0,'127.0.0.1');
  await once(http,'listening');
  process.env.ANTHROPIC_BASE_URL='http://127.0.0.1:'+http.address().port;
  process.env.ANTHROPIC_API_KEY='fixture-only';
  const db=new Database(process.env.DATABASE_PATH);
  try {
    const ws=new EventEmitter();
    ws.OPEN=ws.readyState=1;
    ws.send=()=>{};
    let system;
    handleRelayConnection(ws,{streamReplyImpl:async function* (args){system=args.system;yield 'Tell me more.';}});
    const message=event=>ws.listeners('message')[0](JSON.stringify(event));
    await message({type:'setup',callSid:'CA-relay',from:'+919800000001',customParameters:{direction:'inbound'}});
    await message({type:'prompt',last:true,voicePrompt:'I grow jasmine.',lang:'en-IN'});
    await message({type:'prompt',last:true,voicePrompt:'My OTP is 123456.',lang:'en-IN'});
    await ws.listeners('close')[0]();
    for(let n=0;n<100 && !db.prepare('SELECT 1 FROM calls WHERE call_sid=? AND ended_at IS NOT NULL AND transcript IS NULL').get('CA-relay');n++)
      await new Promise(resolve=>setTimeout(resolve,30));
    const call=db.prepare('SELECT * FROM calls WHERE call_sid=?').get('CA-relay');
    assert.equal(call.transcript,null);
    assert.deepEqual(JSON.parse(call.languages),['en-IN']);
    await message({type:'setup',callSid:'CA-next',from:'+919800000001',customParameters:{direction:'inbound'}});
    await message({type:'prompt',last:true,voicePrompt:'Hello'});
    assert.match(system,/Grows jasmine/);
    assert.match(system,/Discussed the jasmine plant/);
  } finally { db.close(); http.closeAllConnections(); http.close(); }
});

test('a failed summary stays encrypted and retry completes exactly once',async()=>{
  const db=new Database(process.env.DATABASE_PATH);
  try {
    const id='call_retry';
    const encrypted=encryptField(JSON.stringify([{role:'user',content:'I grow roses.'}]));
    db.prepare('INSERT INTO calls(id,elder_id,direction,status,started_at,ended_at,transcript) VALUES(?,?,?,?,?,?,?)')
      .run(id,'eld_demo_kamala','inbound','completed',new Date().toISOString(),new Date().toISOString(),encrypted);
    await assert.rejects(processSummary(db,id,async()=>{throw Error('offline');}));
    assert.equal(db.prepare('SELECT transcript FROM calls WHERE id=?').pluck().get(id),encrypted);
    const generate=async()=>({summary:'Talked about roses.',facts:['Grows roses.'],mood:'happy'});
    await Promise.all([processSummary(db,id,generate),processSummary(db,id,generate)]);
    assert.equal(db.prepare('SELECT count(*) FROM memories WHERE source_call_id=?').pluck().get(id),1);
    assert.equal(db.prepare('SELECT transcript FROM calls WHERE id=?').pluck().get(id),null);
  } finally {db.close();}
});
