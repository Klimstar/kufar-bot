import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

// A separate OS-backed lock, not a transaction on the user's state database.
// Closing/crashing the owning process releases it without stale PID files.
export function lock(directory = '.local') {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, 'instance.sqlite'));
  try {
    db.exec('BEGIN EXCLUSIVE');
    return db;
  } catch (e) {
    db.close();
    if (e.errcode === 5) throw Error('Бот уже запущен или обновляется. Закройте первое окно.');
    throw e;
  }
}
