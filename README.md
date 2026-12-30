# Hotel Manager

Basic hotel management that runs on one computer: room map, reservations, check-in/check-out and money.

## Run it

Requires **Node.js 22.13 or newer** (no other installs needed — it uses Node's built-in SQLite).

```sh
npm start          # or: node server.js
```

Open http://localhost:3000.

All data is saved in `data/hotel.db`. **Back this file up regularly** (copy it somewhere safe) — it is your whole hotel history.

Options (environment variables):

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Web port |
| `HOST` | `127.0.0.1` | Set to `0.0.0.0` to open it to other computers/phones. Requires at least one staff account. |
| `DB_PATH` | `data/hotel.db` | Where the database file lives |
| `TZ` | computer's time zone | The hotel's time zone, e.g. `Asia/Baku`. Decides what "today" is and the times shown. The Docker image sets `Asia/Baku`. |
| `TRUST_PROXY` | off | Set to `1` only behind a proxy that adds `X-Forwarded-For` (the hosting does; the Docker image sets it). Without a proxy anyone could fake that header to dodge the login limit. |

## Staff accounts and permissions

Once any account exists, everyone must log in with their own username and password (sessions last 30 days).
Administrators manage accounts and groups in **Ayarlar → İstifadəçilər**; everyone can change their own name and password with **Məlumatlarım**.
From the command line (this also resets a forgotten password; new accounts made here are administrators):

```sh
npm run user -- Subhan     # creates the account, or sets a new password if it exists
```

Each account belongs to one group, and the group decides what that person may do. Built-in groups:

| Group | Can |
|---|---|
| Administrator | everything, including accounts and groups (its permissions can't be reduced) |
| Menecer | everything except hotel settings and accounts |
| Resepşn | reservations, check-in/out, guest bills, housekeeping |
| Təmizlik xidməti | mark rooms clean / dirty / out of order (sees the room map without guest names) |
| Mühasib | read reservations, finance (reports, income, expenses) |

Administrators can add groups and tick their permissions; changes apply immediately. Everyone sees the room map;
guest names and phones only with "Rezervasiyalara baxmaq". The server checks every request, hiding buttons is only for convenience.
Nobody can change their own group, so there is always an administrator left. Accounts that existed before groups were added became administrators.

Logins pause for 15 minutes after 10 wrong passwords from one address, or 20 wrong passwords for one username from anywhere.

Passwords are stored only as scrypt hashes. Changing a password signs that person out everywhere.

## What it does

- **Növbə (shift sheet)** — replaces the daily Excel sheet. Open the shift with the cash in the drawer; record 12-hour walk-in stays
  (cash / POS / transfer, regular guests marked DM), restaurant sales, expenses and daily wages; close it by counting the cash —
  the sheet shows what should be in the drawer and any shortage. Past sheets can be printed or downloaded for Excel.
  Stay length is set in Settings (default 12 hours); the price is the room's rate. Staff and their daily wages are in Settings → İşçilər.
- **Front desk** — today's arrivals (check in), departures (check out), guests in house with balances, rooms to clean.
- **Room map**
  - *Floor plan* — every room by floor, coloured like the paper map: **red** = occupied, **white** = free, **green** = arriving/booked, striped grey = out of order. Pick any date to see who is where. Click a room to check in/out, change housekeeping status or book it.
  - *Timeline* — rooms × days chart of all bookings. Click an empty square to book that room from that night.
- **Reservations** — create, search, edit, extend, move rooms, cancel, no-show. Double bookings are blocked automatically.
- **Check-in / check-out**
  - Check-in posts the room charge (nights × rate) to the guest bill. Dirty rooms ask for confirmation; out-of-order rooms are blocked.
  - Check-out bills the *actual* nights (early departure = fewer nights, overstay = more), takes the final payment, and marks the room dirty.
- **ID photos** — pick a file, or press "Telefonla çək": the reception phone is connected once per shift with a QR code and its photos land in the form open on the computer. The phone needs to reach the app's address, so this does not work on `localhost`.
- **Money**
  - Each reservation has a bill (folio): room charge, extras (minibar, food, laundry…), deposits, payments, refunds. Printable as an invoice.
  - Hotel expenses (salaries, utilities, supplies…) and other income.
  - Reports for any period: revenue by category, expenses by category, cash in/out by method (cash, card, transfer), occupancy %, average room rate, and all open guest balances.
  - Mistakes are *voided*, not deleted, so history stays auditable. Every entry shows who wrote it, and who voided it and when (Maliyyə → "ləğv edilənlər").
- **Settings** — hotel name, currency (default AZN), rooms (number, floor, type, max persons, nightly rate). "Set rate by type" updates many rooms at once.

## Notes

- The first start creates rooms 101–106, 201–208, 211–216 and 301–313 as *Standard* at 30.00 per night — set the real types and rates in **Settings**.
- Money is stored in whole qəpik/cents to avoid rounding errors.

## Tests

```sh
npm test
```
