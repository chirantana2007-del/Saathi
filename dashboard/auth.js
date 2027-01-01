import bcrypt from 'bcryptjs';
import { randomBytes, createHash } from 'node:crypto';

const ttl = 8 * 60 * 60 * 1000;
const digest = raw => createHash('sha256').update(raw).digest('hex');
const dummyHash = bcrypt.hashSync(randomBytes(32).toString('hex'),12);
const cookieName = 'saathi_family';
const cookieOptions = () => ({
  httpOnly:true, secure:process.env.NODE_ENV==='production', sameSite:'strict', path:'/dashboard',
});

export async function createFamilyAccount(db, username, elderId, password) {
  const login = username.trim().toLowerCase();
  if (!/^[a-z0-9._-]{2,64}$/.test(login)) throw new Error('Use a login of 2–64 letters, digits, dots, underscores or hyphens.');
  const hash = await bcrypt.hash(password,12);
  db.prepare('INSERT INTO family_accounts(login,elder_id,password_hash) VALUES(?,?,?)').run(login,elderId,hash);
}

export async function signIn(db, req, res) {
  const {username,password} = req.body;
  if (typeof username!=='string' || typeof password!=='string' || Buffer.byteLength(password)>72) return false;
  const account=db.prepare('SELECT login,password_hash FROM family_accounts WHERE login=?').get(username.trim().toLowerCase());
  const matches=await bcrypt.compare(password,account?.password_hash ?? dummyHash);
  if (!matches || !account) return false;
  const raw=randomBytes(32).toString('hex');
  db.prepare('DELETE FROM family_sessions WHERE expires_at<=?').run(Date.now());
  db.prepare('INSERT INTO family_sessions(token_hash,login,expires_at) VALUES(?,?,?)').run(digest(raw),account.login,Date.now()+ttl);
  res.cookie(cookieName,raw,{...cookieOptions(),maxAge:ttl});
  return true;
}

function sessionHash(req) {
  const token=(req.headers.cookie || '').match(/(?:^|;\s*)saathi_family=([a-f0-9]{64})(?:;|$)/)?.[1];
  return token ? digest(token) : null;
}

export function currentElder(db,req) {
  return db.prepare(`SELECT e.id,e.name,e.timezone FROM family_sessions s
    JOIN family_accounts a ON a.login=s.login JOIN elders e ON e.id=a.elder_id
    WHERE s.token_hash=? AND s.expires_at>?`).get(sessionHash(req),Date.now());
}

export function signOut(db,req,res) {
  db.prepare('DELETE FROM family_sessions WHERE token_hash=?').run(sessionHash(req));
  res.clearCookie(cookieName,cookieOptions());
}
