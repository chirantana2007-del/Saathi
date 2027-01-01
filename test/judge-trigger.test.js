import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once, EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { judgeRouter } from '../dashboard/trigger.js';
import { openDatabase } from '../src/memory/db.js';
import { handleRelayConnection } from '../src/voice/relay.js';

test('only a code-authorized, verified destination can use a single call slot',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'saathi-judge-'));
  Object.assign(process.env,{DATABASE_PATH:join(dir,'demo.db'),TRIGGER_CODE:'judge-test',TRIGGER_MAX_CALLS_PER_HOUR:'2',TRIGGER_ALLOWED_COUNTRIES:'+1'});
  const texts=[],calls=[];
  const service={
    async send(phone){texts.push(phone);return {sid:'VE'+texts.length};},
    async check(sid,code){return code==='123456' && sid.startsWith('VE');},
    async dial(phone){calls.push(phone);},
  };
  const app=express();
  app.use(express.urlencoded({extended:false}),judgeRouter((_title,html)=>html,()=>service));
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const db=openDatabase();
  try {
    const url='http://127.0.0.1:'+server.address().port;
    const post=(path,fields)=>fetch(url+path,{method:'POST',body:new URLSearchParams(fields)});
    const first='+12025550101',second='+12025550102',third='+12025550103';
    assert.equal((await post('/verify',{access:'wrong',phone:first})).status,403);
    assert.equal((await post('/verify',{access:'judge-test',phone:'+442012345678'})).status,400);
    assert.deepEqual(texts,[]);
    async function begin(phone) {
      const res=await post('/verify',{access:'judge-test',phone});
      assert.equal(res.status,200);
      return (await res.text()).match(/name="token" value="([a-f0-9]+)"/)[1];
    }
    const call=(token,otp,phone)=>post('/call',{token,otp,phone});
    assert.equal((await call('0'.repeat(64),'123456',first)).status,403);
    const token=await begin(first);
    assert.equal((await call(token,'000000',first)).status,403);
    assert.deepEqual(calls,[]);
    const results=await Promise.all([call(token,'123456',third),call(token,'123456',third)]);
    assert.equal(results.filter(r=>r.status===200).length,1);
    assert.deepEqual(calls,[first]);
    assert.equal((await post('/verify',{access:'judge-test',phone:'+1 (202) 555-0101'})).status,429);
    const expired=await begin(second);
    db.prepare('UPDATE judge_attempts SET created_at=? WHERE phone=?').run(Date.now()-601000,second);
    assert.equal((await call(expired,'123456',second)).status,403);
    const next=await begin(second);
    assert.equal((await call(next,'123456',second)).status,200);
    assert.equal((await post('/verify',{access:'judge-test',phone:third})).status,429);
    assert.deepEqual(calls,[first,second]);
  } finally {
    server.closeAllConnections(); await new Promise(done=>server.close(done));
    db.close();rmSync(dir,{recursive:true,force:true});
  }
});

test('judge Relay uses a fictional profile and exposes no family write tools',async()=>{
  const ws=Object.assign(new EventEmitter(),{OPEN:1,readyState:1,send(){}});
  let observed;
  handleRelayConnection(ws,{streamReplyImpl:async function* (args){observed=args;yield 'Hello.';}});
  const message=event=>ws.listeners('message')[0](JSON.stringify(event));
  await message({type:'setup',callSid:'CAjudge',customParameters:{direction:'judge-demo',elderId:'real-profile'}});
  await message({type:'prompt',voicePrompt:'Hello',last:true});
  assert.match(observed.system,/Fictional demo elder/);
  assert.equal(observed.executeTool,undefined);
  await ws.listeners('close')[0]();
});
