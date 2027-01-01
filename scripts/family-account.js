import { randomBytes } from 'node:crypto';
import { openDatabase } from '../src/memory/db.js';
import { createFamilyAccount } from '../dashboard/auth.js';

const [username,elderId]=process.argv.slice(2);
if (!username || !elderId) throw new Error('Usage: npm run family-account -- <username> <elder-id>');
const db=openDatabase();
try {
  if (!db.prepare('SELECT 1 FROM elders WHERE id=?').get(elderId)) throw new Error('Unknown elder ID.');
  const password=randomBytes(24).toString('base64url');
  await createFamilyAccount(db,username,elderId,password);
  console.log('Family account created. Share this generated password privately:',password);
} finally {db.close();}
