import { openDatabase } from '../src/memory/db.js';
import { encryptField } from '../src/memory/crypto.js';
import { getElderByPhone, getCallContext, getEmergencyContacts } from '../src/memory/mock.js';

const timestamp = new Date().toISOString();
const profiles = [];
for (const phone of ['+919876543210', '+919800000001']) {
  const elder = await getElderByPhone(phone);
  profiles.push({
    elder,
    context: await getCallContext(elder.id),
    contacts: await getEmergencyContacts(elder.id),
  });
}

const db = openDatabase();
try {
  const elderRow = db.prepare(`INSERT INTO elders
    (id, name, preferred_name, phone, timezone, preferred_lang, profile_notes, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`);
  const contactRow = db.prepare(`INSERT INTO family_contacts
    (id, elder_id, name, relation, phone, priority)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`);
  const medRow = db.prepare(`INSERT INTO medications
    (id, elder_id, name, friendly_name, times)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`);
  const factRow = db.prepare(`INSERT INTO memories
    (id, elder_id, fact, category, created_at)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`);

  db.transaction(() => {
    for (const { elder, context, contacts } of profiles) {
      elderRow.run(elder.id, elder.name, elder.preferredName, elder.phone, elder.timezone,
        elder.preferredLang, encryptField(elder.profileNotes), timestamp);
      for (const c of contacts) contactRow.run(c.id, elder.id, c.name, c.relation, c.phone, c.priority);
      for (const doses of Map.groupBy(context.medsDueToday, dose => dose.medicationId).values()) {
        const { medicationId, friendlyName } = doses[0];
        medRow.run(medicationId, elder.id, friendlyName, friendlyName, JSON.stringify(doses.map(dose => dose.slot)));
      }
      for (const f of context.facts) factRow.run(f.id, elder.id, encryptField(f.fact), f.category, timestamp);
    }
  })();
  console.log('Demo seed complete: Kamala and Ramesh.');
} finally {
  db.close();
}
