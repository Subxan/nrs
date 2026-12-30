// Test accounts and staff for trying the app locally, one account per group, so each side can be checked:
// administrator, manager, reception, housekeeping, accountant.
//   npm run demo-staff
// Passwords are made up at random and written to data/demo-hesablar.txt (data/ is not in git).
// Run again to make new passwords for the same accounts. Refuses to run on the hosted server.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const dbPath = path.resolve(process.env.DB_PATH || path.join(process.cwd(), 'data', 'hotel.db'));
const localData = path.resolve(process.cwd(), 'data');
if (process.env.NODE_ENV === 'production' || dbPath.startsWith('/data') || !dbPath.startsWith(localData + path.sep)) {
  console.error(`Test hesabları yalnız lokal bazada yaradılır (data/ qovluğu). Baza: ${dbPath}`);
  process.exit(1);
}

const { db } = await import('../src/db.js');
const { createUser, setPassword, findUser, listGroups } = await import('../src/auth.js');
await import('../src/shifts.js'); // makes sure the staff table exists

const ACCOUNTS = [
  ['admin', 'Administrator', 'hər şey: istifadəçilər, ayarlar, maliyyə, növbə hesabatı'],
  ['menecer', 'Menecer', 'ayarlardan başqa hər şey'],
  ['hikmet', 'Resepşn', 'növbə, girişlər, rezervasiyalar, kassa'],
  ['aynure', 'Resepşn', 'ikinci resepşn: Hikmətin növbəsi açıqdırsa yalnız "davam edən növbə" görür'],
  ['rubabe', 'Təmizlik xidməti', 'yalnız təmizlik və otaq xəritəsi'],
  ['muhasib', 'Mühasib', 'maliyyə və növbə hesabatı'],
];
const STAFF = [
  ['Hikmət', 'Resepşn', 3000],
  ['Rübabə', 'Təmizlikçi', 2000],
  ['Aynurə', 'Təmizlikçi', 2000],
  ['Qədir', 'Ofis', 2500],
];

const groups = Object.fromEntries(listGroups().map((g) => [g.name, g]));
const password = () => `test-${crypto.randomBytes(3).toString('hex')}`;
const lines = [
  'Lokal test hesabları (yalnız bu kompüterdəki baza üçün). Yenidən yaratmaq: npm run demo-staff',
  `Baza: ${dbPath}`,
  `Yaradılıb: ${new Date().toLocaleString('az-AZ')}`,
  '',
];
for (const [username, groupName, what] of ACCOUNTS) {
  const group = groups[groupName];
  if (!group) { console.warn(`"${groupName}" qrupu yoxdur, ${username} keçildi`); continue; }
  const pass = password();
  const existing = findUser(username);
  if (existing) setPassword(existing.id, pass);
  else createUser(username, pass, group.id);
  // The very first account is always made an administrator; put each one in its own group.
  db.prepare('UPDATE users SET group_id = ? WHERE username = ?').run(group.id, findUser(username).username);
  lines.push(`${groupName.padEnd(18)} istifadəçi: ${username.padEnd(9)} şifrə: ${pass}   (${what})`);
}

const addStaff = db.prepare('INSERT INTO staff(name, role, daily_wage) VALUES (?, ?, ?) ON CONFLICT(name) DO NOTHING');
for (const s of STAFF) addStaff.run(...s);
lines.push('', `İşçilər siyahısına (Ayarlar → İşçilər): ${STAFF.map((s) => s[0]).join(', ')}`);

const file = path.join(localData, 'demo-hesablar.txt');
fs.writeFileSync(file, lines.join('\n') + '\n');
console.log(`${ACCOUNTS.length} test hesabı hazırdır. İstifadəçi adları və şifrələr: ${file}`);
