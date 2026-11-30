// Create a staff account, or reset its password if it already exists.
//   npm run user -- <username>
// The password is asked for (hidden). For scripts, it can be piped in on standard input instead.
import readline from 'node:readline';
import { db } from '../src/db.js';
import { createUser, setPassword } from '../src/auth.js';

const username = process.argv[2];
if (!username) {
  console.error('Usage: npm run user -- <username>');
  process.exit(1);
}

function ask(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
    if (process.stdin.isTTY) {
      process.stdout.write(question);
      rl._writeToOutput = () => {}; // hide what is typed
    }
    rl.once('line', (line) => { rl.close(); if (process.stdin.isTTY) process.stdout.write('\n'); resolve(line); });
  });
}

const password = await ask(`Password for ${username}: `);
if (process.stdin.isTTY && (await ask('Repeat password: ')) !== password) {
  console.error('Passwords do not match.');
  process.exit(1);
}

try {
  const existing = db.prepare('SELECT id, username FROM users WHERE username = ?').get(username);
  if (existing) {
    setPassword(existing.id, password);
    console.log(`Password changed for ${existing.username}.`);
  } else {
    console.log(`Created user ${createUser(username, password).username}.`);
  }
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
