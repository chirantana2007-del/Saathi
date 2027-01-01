import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { openDatabase } from '../src/memory/db.js';
import { createServer } from '../src/server.js';
import { createFamilyAccount } from '../dashboard/auth.js';

test('each family session sees only its own calls, mood, medicines and alerts',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'saathi-family-'));
  process.env.DATABASE_PATH=join(dir,'test.db');
  process.env.NODE_ENV='production';
  const db=openDatabase();
  const server=createServer();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/dashboard';
  const request=(path,options={})=>fetch(url+path,{redirect:'manual',...options});
  const credentials=[];
  try {
    for (const [elder,login,mood,status] of [['Kamala','priya','happy','ringing'],['Ramesh','arjun','low','failed']]) {
      const at='2027-01-02T05:00:00Z';
      db.prepare('INSERT INTO elders(id,name,phone,created_at) VALUES(?,?,?,?)').run(elder,elder,elder,at);
      db.prepare("INSERT INTO calls(id,elder_id,direction,status,started_at) VALUES(?,?,'inbound',?,?)").run(elder,elder,status,at);
      db.prepare('INSERT INTO call_summaries(call_id,elder_id,summary,mood,created_at) VALUES(?,?,?,?,?)').run(elder,elder,'',mood,at);
      db.prepare("INSERT INTO medications(id,elder_id,name,times) VALUES(?,?,?,'[]')").run(elder,elder,'Tablet for '+elder);
      db.prepare("INSERT INTO med_logs(id,medication_id,elder_id,local_date,slot,status,logged_at) VALUES(?,?,?,'2027-01-02','08:00','taken',?)").run(elder,elder,elder,at);
      db.prepare("INSERT INTO alerts(id,elder_id,type,detail,created_at) VALUES(?,?,'danger_word',?,?)").run(elder,elder,'Alert for '+elder,at);
      const password=randomBytes(20).toString('hex');
      await createFamilyAccount(db,login,elder,password);
      credentials.push({elder,login,password,markers:[elder,'inbound · '+status,'>'+mood+'<','Tablet for '+elder,'Alert for '+elder]});
    }
    assert.equal((await request('/?elderId=Kamala')).status,303);
    const login=(username,password,elderId)=>request('/login',{method:'POST',body:new URLSearchParams({username,password,elderId})});
    assert.equal((await login('priya','incorrect','Kamala')).status,401);
    for (const [i,user] of credentials.entries()) {
      const other=credentials[1-i];
      const response=await login(user.login,user.password,other.elder);
      assert.equal(response.status,303);
      const header=response.headers.get('set-cookie');
      for (const attr of ['HttpOnly','Secure','SameSite=Strict']) assert.ok(header.includes(attr));
      const cookie=header.split(';')[0];
      const page=await request('/?elderId='+other.elder,{headers:{cookie}});
      assert.equal(page.status,200);
      assert.equal(page.headers.get('cache-control'),'no-store');
      const html=await page.text();
      for (const marker of user.markers) assert.ok(html.includes(marker),marker);
      for (const marker of other.markers) assert.ok(!html.includes(marker),marker);
      assert.equal((await request('/'+other.elder,{headers:{cookie}})).status,404);
      await request('/logout',{method:'POST',headers:{cookie}});
      assert.equal((await request('/',{headers:{cookie}})).status,303);
    }
  } finally {
    server.closeAllConnections(); await new Promise(done=>server.close(done));
    db.close(); rmSync(dir,{recursive:true,force:true});
  }
});
