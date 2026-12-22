// src/voice/memory.js (chir)
//
// The ONE place voice code gets memory functions from (INTERFACES.md section 5).
// USE_MOCK_MEMORY=true  -> src/memory/mock.js  (Friend commits it by Sat 19 Dec)
// USE_MOCK_MEMORY=false -> src/memory/index.js (the real SQLite layer)
// Until Friend's file exists we use a tiny stand-in below, so today's call works.
import { makeLogger } from '../shared/logger.js';

const log = makeLogger('voice');

// Stand-in: a FAKE demo elder (security rule S16: fake data only). It matches
// whatever phone you put in MY_PHONE in your .env, so calling from your own
// phone lets you test "greeted by name". Delete once mock.js lands.
const FAKE_ELDER = {
  id: 'eld_demo_kamala',
  name: 'Kamala',
  preferredName: 'Kamala ji',
  timezone: 'Asia/Kolkata',
  preferredLang: 'en-IN',
  profileNotes: 'Widow, 74, loves her guava tree and old Rajkumar films. Slightly hard of hearing.',
};
const standIn = {
  async getElderByPhone(phone) {
    return process.env.MY_PHONE && phone === process.env.MY_PHONE ? FAKE_ELDER : null;
  },
  async getCallContext(elderId) {
    if (elderId !== FAKE_ELDER.id) return null;
    return {
      elder: FAKE_ELDER,
      family: [{ id: 'fam_demo_priya', name: 'Priya', relation: 'daughter' }],
      facts: [{ id: 'mem_demo_1', fact: 'Grandson Arjun starts college in Pune in January', category: 'family' }],
      recentSummaries: [],
      medsDueToday: [],
      localNow: new Date().toISOString(),
    };
  },
};

let impl;
export async function memory() {
  if (impl) return impl;
  const file = process.env.USE_MOCK_MEMORY === 'false' ? 'index.js' : 'mock.js';
  try {
    impl = await import(`../memory/${file}`);
    log.info('memory loaded', { file });
  } catch (err) {
    if (err.code !== 'ERR_MODULE_NOT_FOUND') throw err;
    log.warn('memory module missing, using stand-in', { file });
    impl = standIn;
  }
  return impl;
}
