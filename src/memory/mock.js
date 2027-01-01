// Local demo memory. Restarting the process restores both fictional profiles.
import { randomUUID } from 'node:crypto';

const profiles = new Map();
const calls = new Map();
const alerts = new Map();

function demo(name, phone, lang, notes, family, medicine, slots, fact) {
  const slug = name.toLowerCase();
  const id = 'eld_demo_' + slug;
  profiles.set(id, {
    phone,
    elder: { id, name, preferredName: name + ' ji', timezone: 'Asia/Kolkata', preferredLang: lang, profileNotes: notes },
    family: [{ id: 'fam_demo_' + family.name.toLowerCase(), ...family, priority: 1 }],
    meds: slots.map(slot => ({ medicationId: 'med_demo_' + slug, friendlyName: medicine, slot })),
    facts: [{ id: 'mem_demo_' + slug, fact, category: 'interest', importance: 3 }],
    doses: new Map(), stories: [], moods: [], recentSummaries: [],
  });
}

demo('Kamala', '+919876543210', 'kn-IN', 'Enjoys her guava tree and old Rajkumar films.',
  { name: 'Priya', relation: 'daughter', phone: '+12025550101' },
  'BP tablet', ['08:00', '20:00'], 'She tends the guava tree in her courtyard.');
demo('Ramesh', '+919800000001', 'hi-IN', 'A retired railway clerk who loves cricket stories.',
  { name: 'Arjun', relation: 'grandson', phone: '+12025550102' },
  'diabetes tablet', ['09:00'], 'He used to follow cricket matches at the railway station.');

function digits(phone) {
  const value = String(phone ?? '').replace(/[\s()+.-]/g, '').replace(/^00/, '');
  return /^\d{10}$/.test(value) ? '91' + value : value;
}

export async function getElderByPhone(phone) {
  const number = digits(phone);
  if (!number) return null;
  const profile = [...profiles.values()].find(p => digits(p.phone) === number)
    ?? (digits(process.env.MY_PHONE) === number && profiles.get('eld_demo_kamala'));
  return profile ? structuredClone({ ...profile.elder, phone: profile.phone }) : null;
}

// Both demo elders live in India, which uses UTC+05:30 year-round.
function indiaTime(now) {
  return new Date(now.getTime() + 330 * 60000).toISOString().slice(0, 19) + '+05:30';
}

export async function getCallContext(elderId, { now = new Date() } = {}) {
  const p = profiles.get(elderId);
  if (!p) return null;
  const localNow = indiaTime(now);
  const date = localNow.slice(0, 10);
  return structuredClone({
    elder: p.elder, family: p.family.map(({ id, name, relation }) => ({ id, name, relation })),
    facts: p.facts.toSorted((a, b) => b.importance - a.importance).slice(0, 12)
      .map(({ id, fact, category }) => ({ id, fact, category })),
    recentSummaries: p.recentSummaries.slice(0, 3),
    medsDueToday: p.meds.map(m => ({ ...m, status: p.doses.get([date, m.medicationId, m.slot].join('/')) ?? 'unknown' })),
    localNow,
  });
}

export async function getEmergencyContacts(elderId) {
  return structuredClone(profiles.get(elderId)?.family ?? []);
}

export async function startCall({ callSid, elderId, direction }) {
  if (!calls.has(callSid)) calls.set(callSid, { callId: 'call_' + randomUUID(), elderId, direction });
  return { callId: calls.get(callSid).callId };
}

export async function endCall({ callSid, status, transcript, languages }) {
  const call = calls.get(callSid);
  if (call) Object.assign(call, { status, transcript, languages, endedAt: Date.now() });
}

export async function logMedicine({ elderId, medicationId, slot, status }) {
  const p = profiles.get(elderId);
  if (!p?.meds.some(m => m.medicationId === medicationId && m.slot === slot)) return;
  if (!['taken', 'skipped'].includes(status)) throw new Error('Unknown medicine status');
  p.doses.set([indiaTime(new Date()).slice(0, 10), medicationId, slot].join('/'), status);
}

export async function logMood({ elderId, callSid, mood, note }) {
  profiles.get(elderId)?.moods.push({ callSid, mood, note });
}

export async function saveStory({ elderId, callSid, title, text, lang }) {
  const p = profiles.get(elderId);
  if (!p) return null;
  const storyId = 'story_' + randomUUID();
  p.stories.push({ storyId, callSid, title, text, lang });
  return { storyId };
}

export async function saveFact({ elderId, fact, category = 'other', importance = 3 }) {
  const p = profiles.get(elderId);
  if (!p) return null;
  const memoryId = 'mem_' + randomUUID();
  p.facts.unshift({ id: memoryId, fact, category, importance });
  return { memoryId };
}

export async function createAlert({ elderId, callSid, type, detail }) {
  if (!profiles.has(elderId)) return null;
  const alertId = 'alt_' + randomUUID();
  alerts.set(alertId, { elderId, callSid, type, detail, status: 'open' });
  return { alertId };
}

export async function updateAlert({ alertId, status }) {
  const alert = alerts.get(alertId);
  if (alert) alert.status = status;
}

export async function purgeOldTranscripts(olderThanDays = 7) {
  let count = 0;
  const cutoff = Date.now() - olderThanDays * 86400000;
  for (const call of calls.values()) {
    if (call.transcript != null && call.endedAt <= cutoff) {
      delete call.transcript;
      count++;
    }
  }
  return count;
}

export async function deleteElderData(elderId) {
  const p = profiles.get(elderId);
  if (!p) return { deletedRows: 0 };
  let deletedRows = 1 + p.family.length + p.facts.length + p.stories.length + p.moods.length
    + p.recentSummaries.length + p.doses.size + new Set(p.meds.map(m => m.medicationId)).size;
  for (const records of [calls, alerts]) {
    for (const [id, record] of records) {
      if (record.elderId === elderId) {
        records.delete(id);
        deletedRows++;
      }
    }
  }
  profiles.delete(elderId);
  return { deletedRows };
}
