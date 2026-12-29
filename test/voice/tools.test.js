import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { handleRelayConnection } from '../../src/voice/relay.js';
import { streamReply } from '../../src/voice/llm.js';
import { closeDatabase } from '../../src/memory/index.js';
import { decryptField } from '../../src/memory/crypto.js';

function scriptedModel(actions, requests) {
  return request => {
    requests.push(structuredClone(request));
    const first = requests.length === 1;
    return {
      async *[Symbol.asyncIterator]() {
        if (!first) yield { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Thank you.' } };
      },
      async finalMessage() {
        return first
          ? { stop_reason: 'tool_use', content: actions.map(([name,input],i) => ({ type:'tool_use', id:'use_'+i, name,input })) }
          : { stop_reason: 'end_turn', content: [{ type:'text',text:'Thank you.' }] };
      },
    };
  };
}

test('interleaved Relay sessions write all four tools only for the current elder and call', async () => {
  const dir = mkdtempSync(join(tmpdir(),'saathi-voice-tools-'));
  process.env.DATABASE_PATH = join(dir,'test.db');
  process.env.DATA_ENCRYPTION_KEY = randomBytes(32).toString('base64');
  process.env.USE_MOCK_MEMORY = 'false';
  execFileSync(process.execPath,['scripts/seed.js']);
  const db = new Database(process.env.DATABASE_PATH);
  try {
    const callers = [
      { name:'kamala', phone:'+919876543210', slot:'08:00', status:'taken', mood:'happy', story:'My tree has fruit.', detail:'I slipped.', lang:'kn-IN' },
      { name:'ramesh', phone:'+919800000001', slot:'09:00', status:'skipped', mood:'low', story:'We played cricket.', detail:'I feel unsteady.', lang:'hi-IN' },
    ];
    await Promise.all(callers.map(async (p,i) => {
      const other = callers[1-i];
      const actions = [
        ['log_medicine',{ medication_id:'med_demo_'+p.name, slot:p.slot, status:p.status }],
        ['log_mood',{ mood:p.mood }],
        ['save_story',{ text:p.story, lang:p.lang }],
        ['escalate',{ type:'danger_word', detail:p.detail }],
        ['log_medicine',{ medication_id:'med_demo_'+other.name, slot:other.slot, status:p.status }],
        ['save_story',{ text:'Wrong owner', lang:p.lang, elderId:'eld_demo_'+other.name }],
      ];
      const requests = [];
      const ws = new EventEmitter();
      ws.OPEN = ws.readyState = 1;
      const speech = [];
      ws.send = raw => speech.push(JSON.parse(raw).token);
      const model = scriptedModel(actions, requests);
      handleRelayConnection(ws,{ streamReplyImpl: args => streamReply(args,model) });
      const dispatch = frame => ws.listeners('message')[0](JSON.stringify(frame));
      await dispatch({ type:'setup',callSid:'CA-'+p.name,from:p.phone,customParameters:{ direction:'inbound' } });
      await dispatch({ type:'prompt',last:true,lang:p.lang,voicePrompt:p.story });
      assert.equal(requests[0].tools.length,4);
      assert.match(requests[0].system,new RegExp('med_demo_'+p.name));
      const results = requests[1].messages.at(-1).content;
      assert.deepEqual(results.map(r=>Boolean(r.is_error)),[false,false,false,false,true,true]);
      assert.equal(speech.join(''),'Thank you.');
    }));
    for (const p of callers) {
      const elderId = 'eld_demo_'+p.name;
      const call = db.prepare('SELECT id FROM calls WHERE call_sid=? AND elder_id=?').get('CA-'+p.name,elderId);
      for (const table of ['med_logs','call_summaries','stories','alerts']) {
        assert.equal(db.prepare('SELECT count(*) FROM '+table).pluck().get(),2);
        const record = db.prepare('SELECT * FROM '+table+' WHERE elder_id=? AND call_id=?').get(elderId,call.id);
        assert.ok(record,table+' linked to '+p.name);
        if (table==='med_logs') assert.deepEqual([record.medication_id,record.slot,record.status],['med_demo_'+p.name,p.slot,p.status]);
        if (table==='call_summaries') assert.equal(record.mood,p.mood);
        if (table==='stories') assert.deepEqual([decryptField(record.text),record.lang],[p.story,p.lang]);
        if (table==='alerts') assert.deepEqual([record.type,record.detail,record.status],['danger_word',p.detail,'open']);
      }
    }
  } finally {
    // Allow the startup queue to finish its scheduled scan before closing its DB.
    await new Promise(resolve=>setImmediate(resolve));
    closeDatabase();
    db.close();
    rmSync(dir,{recursive:true,force:true});
  }
});
