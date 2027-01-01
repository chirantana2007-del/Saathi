import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { openDatabase } from '../src/memory/db.js';
import { encryptField, decryptField } from '../src/memory/crypto.js';
import { generateWeeklyLetters } from '../src/jobs/memoryLetter.js';
import { buildSystemPrompt } from '../src/voice/persona.js';

test('story mode asks a known caller before saving a family memory', () => {
  const prompt = buildSystemPrompt({context:{elder:{name:'Kamala'}}});
  assert.match(prompt,/ask whether to save it for their family Memory Letter/i);
  assert.match(prompt,/Respect a refusal/);
  assert.doesNotMatch(buildSystemPrompt(),/use save_story/);
});

test('weekly letters keep each elder’s stories and local weeks separate on repeated runs', () => {
  process.env.DATA_ENCRYPTION_KEY = randomBytes(32).toString('base64');
  const db = openDatabase(':memory:');
  try {
    const elder = db.prepare('INSERT INTO elders(id,name,phone,timezone,created_at) VALUES(?,?,?,?,?)');
    for (const [id,zone] of [['Kamala','Asia/Kolkata'],['Ramesh','America/New_York'],['Empty','Asia/Kolkata']])
      elder.run(id,id,id,zone,'2026-12-01');
    const story = db.prepare('INSERT INTO stories(id,elder_id,text,created_at) VALUES(?,?,?,?)');
    story.run('k1','Kamala',encryptField('We planted guava.'),'2026-12-31T12:00:00Z');
    story.run('r1','Ramesh',encryptField('We played cricket.'),'2026-12-31T12:00:00Z');
    story.run('k2','Kamala',encryptField('I baked bread.'),'2027-01-03T16:00:00Z');
    story.run('k3','Kamala',encryptField('A brand new week.'),'2027-01-03T19:00:00Z');
    const run = timestamp => generateWeeklyLetters(db,new Date(timestamp));
    assert.equal(run('2027-01-03T18:29:59Z'),0);
    assert.equal(run('2027-01-03T19:30:00Z'),1);
    assert.equal(run('2027-01-04T05:00:00Z'),1);
    assert.equal(run('2027-01-04T06:00:00Z'),0);
    const letters=db.prepare('SELECT * FROM letters ORDER BY elder_id').all();
    assert.deepEqual(letters.map(l=>l.elder_id),['Kamala','Ramesh']);
    for (const letter of letters) {
      assert.equal(letter.week_start,'2026-12-28');
      assert.equal(letter.sent_at,null);
      assert.doesNotMatch(letter.body,/guava|cricket/);
      const body=decryptField(letter.body);
      const linked=db.prepare('SELECT elder_id,id FROM stories WHERE included_in_letter_id=? ORDER BY id').all(letter.id);
      assert.ok(linked.every(s=>s.elder_id===letter.elder_id));
      if (letter.elder_id==='Kamala') {
        assert.deepEqual(linked.map(s=>s.id),['k1','k2']);
        assert.match(body,/guava[^]*baked bread/);
        assert.doesNotMatch(body,/Ramesh|cricket|brand new week/);
      } else {
        assert.deepEqual(linked.map(s=>s.id),['r1']);
        assert.match(body,/played cricket/);
        assert.doesNotMatch(body,/Kamala|guava|bread/);
      }
    }
  } finally { db.close(); }
});
