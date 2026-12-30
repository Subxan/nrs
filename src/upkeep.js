// What the program does by itself once a day. The hosting has no scheduled jobs and puts the program to sleep when nobody
// uses it, so it is done behind the first request of the day.
import { db, getSettings } from './db.js';
import { today, nowStamp } from './util.js';
import { dailyBackup } from './backup.js';
import { dropOldFiles, sealOldFiles } from './files.js';

let done = '';
let tried = 0;

/** Bookings whose last day passed and nobody came: they go off the arrivals. Money taken for them stays on their bill. */
function markNoShows(day) {
  db.prepare(`UPDATE reservations SET status = 'no_show', status_by = 'avtomatik', status_at = ? WHERE status = 'booked' AND check_out < ?`)
    .run(nowStamp(), day);
}

export function upkeep() {
  const day = today();
  if (done === day || Date.now() - tried < 600000) return;
  tried = Date.now();
  setImmediate(() => {
    try {
      dailyBackup(day); // first: what follows changes things
      markNoShows(day);
      sealOldFiles();
      dropOldFiles(Number(getSettings().id_photo_months), day);
      done = day;
    } catch (e) { console.error('Daily upkeep:', e); } // tried again in ten minutes
  });
}
