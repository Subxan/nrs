// The same request sent twice is carried out once. The page gives every save a random key (Idempotency-Key);
// when the connection drops after the server has written the sale and the person presses the button again,
// the key is the same, and the first answer is sent back instead of writing a second sale.
// Only successful answers are kept, for a day.
import { db } from './db.js';

db.exec(`CREATE TABLE IF NOT EXISTS request_keys (
  key      TEXT PRIMARY KEY,
  path     TEXT    NOT NULL,
  at       INTEGER NOT NULL,
  response TEXT    NOT NULL
)`);
const DAY = 86400000;
// Keys belong to the person: nobody can read someone else's answer by guessing one.
const own = (key, user) => `${user?.id ?? 0}:${String(key).slice(0, 80)}`;

export function replay(key, user, path) {
  const r = db.prepare('SELECT response FROM request_keys WHERE key = ? AND path = ? AND at > ?').get(own(key, user), path, Date.now() - DAY);
  return r ? JSON.parse(r.response) : null;
}

export function remember(key, user, path, result) {
  db.prepare('DELETE FROM request_keys WHERE at < ?').run(Date.now() - DAY);
  db.prepare('INSERT OR REPLACE INTO request_keys(key, path, at, response) VALUES (?, ?, ?, ?)')
    .run(own(key, user), path, Date.now(), JSON.stringify(result));
}
