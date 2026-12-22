import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CallSession, truncateToHeard, FALLBACK_LINE } from '../../src/voice/session.js';

// A fake LLM: yields the given chunks, one per tick, and respects abort.
function fakeStream(chunks, { failAfter } = {}) {
  return async function* ({ signal }) {
    for (let i = 0; i < chunks.length; i++) {
      if (failAfter === i) throw new Error('boom');
      await new Promise((r) => setTimeout(r, 5));
      if (signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      yield chunks[i];
    }
  };
}

function makeSession(stream) {
  const sent = [];
  const s = new CallSession({ callSid: 'CAtest', send: (m) => sent.push(m), streamReply: stream, systemPrompt: 'sys' });
  return { s, sent };
}

test('truncateToHeard keeps only the heard part', () => {
  assert.equal(truncateToHeard('Hello Kamala ji. How is the guava tree?', 'Hello Kamala ji.'), 'Hello Kamala ji.');
  assert.equal(truncateToHeard('Hello there', ''), '');
  assert.equal(truncateToHeard('Hello there', 'Helo'), 'Helo'); // mismatch -> heard text
});

test('a normal turn streams tokens, ends with last:true, saves full reply', async () => {
  const { s, sent } = makeSession(fakeStream(['Hello ', 'Kamala ji.']));
  await s.handlePrompt('Hi Saathi');
  assert.deepEqual(sent.map((m) => m.token), ['Hello ', 'Kamala ji.', '']);
  assert.equal(sent.at(-1).last, true);
  assert.deepEqual(s.history, [
    { role: 'user', content: 'Hi Saathi' },
    { role: 'assistant', content: 'Hello Kamala ji.' },
  ]);
});

test('interrupt while streaming aborts and saves only what was heard', async () => {
  const { s, sent } = makeSession(fakeStream(['One. ', 'Two. ', 'Three. ', 'Four.']));
  const p = s.handlePrompt('Count');
  await new Promise((r) => setTimeout(r, 12)); // ~2 chunks out
  s.handleInterrupt('One.');
  await p;
  assert.ok(!sent.some((m) => m.last), 'no last:true after an interrupt');
  assert.deepEqual(s.history.at(-1), { role: 'assistant', content: 'One.' });
});

test('interrupt after streaming finished trims the saved reply', async () => {
  const { s } = makeSession(fakeStream(['Long reply ', 'still being spoken.']));
  await s.handlePrompt('Hi');
  s.handleInterrupt('Long reply');
  assert.equal(s.history.at(-1).content, 'Long reply');
});

test('interrupt before any word was heard drops the reply and merges user turns', async () => {
  const { s } = makeSession(fakeStream(['Hello.']));
  await s.handlePrompt('Hi');
  s.handleInterrupt('');
  await s.handlePrompt('Wait, one thing');
  assert.equal(s.history[0].content, 'Hi\nWait, one thing');
  assert.equal(s.history[1].role, 'assistant');
});

test('LLM error sends the fallback line so the call never goes silent', async () => {
  const { s, sent } = makeSession(fakeStream(['a'], { failAfter: 0 }));
  await s.handlePrompt('Hi');
  assert.deepEqual(sent.at(-1), { type: 'text', token: FALLBACK_LINE, last: true });
});
