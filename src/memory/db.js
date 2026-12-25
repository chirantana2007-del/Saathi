import Database from 'better-sqlite3';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

export function openDatabase(path = process.env.DATABASE_PATH || './data/saathi.db') {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  try {
    db.pragma('foreign_keys = ON');
    const schema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
    db.transaction(() => db.exec(schema))();
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
