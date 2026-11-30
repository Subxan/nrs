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

## Staff accounts

Once any account exists, everyone must log in with their own username and password (sessions last 30 days).
Manage accounts in **Ayarlar → İstifadəçilər** (add, change password, remove), or from the command line —
this also resets a forgotten password:

```sh
npm run user -- Subhan     # creates the account, or sets a new password if it exists
```

Passwords are stored only as scrypt hashes. Changing a password signs that person out everywhere.

## What it does

- **Front desk** — today's arrivals (check in), departures (check out), guests in house with balances, rooms to clean.
- **Room map**
  - *Floor plan* — every room by floor, coloured like the paper map: **red** = occupied, **white** = free, **green** = arriving/booked, striped grey = out of order. Pick any date to see who is where. Click a room to check in/out, change housekeeping status or book it.
  - *Timeline* — rooms × days chart of all bookings. Click an empty square to book that room from that night.
- **Reservations** — create, search, edit, extend, move rooms, cancel, no-show. Double bookings are blocked automatically.
- **Check-in / check-out**
  - Check-in posts the room charge (nights × rate) to the guest bill. Dirty rooms ask for confirmation; out-of-order rooms are blocked.
  - Check-out bills the *actual* nights (early departure = fewer nights, overstay = more), takes the final payment, and marks the room dirty.
- **Money**
  - Each reservation has a bill (folio): room charge, extras (minibar, food, laundry…), deposits, payments, refunds. Printable as an invoice.
  - Hotel expenses (salaries, utilities, supplies…) and other income.
  - Reports for any period: revenue by category, expenses by category, cash in/out by method (cash, card, transfer), occupancy %, average room rate, and all open guest balances.
  - Mistakes are *voided*, not deleted, so history stays auditable.
- **Settings** — hotel name, currency (default AZN), rooms (number, floor, type, max persons, nightly rate). "Set rate by type" updates many rooms at once.

## Notes

- The first start creates rooms 101–106, 201–208, 211–216 and 301–313 as *Standard* at 50.00 per night — set the real types and rates in **Settings**.
- Money is stored in whole qəpik/cents to avoid rounding errors.

## Tests

```sh
npm test
```
