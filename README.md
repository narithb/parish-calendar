# Parish Planning Calendar

A shared, real-time calendar for parish and community event planning. Members create
an account with their name and email, then add, edit and browse events together.
Everyone sees the same calendar, and changes made by one member appear for the others
within 30 seconds (or immediately when they return to the tab).

Styled with a Catholic-inspired palette: Marian blue, liturgical gold, burgundy and parchment.

## Features

- Account sign-up and sign-in with name, email and password (passwords are hashed with scrypt)
- Month view with event previews, plus a day panel and "Coming up" list
- Create, edit and delete events: title, date, start/end time, category, location, details
- Categories with colour coding: Liturgy, Sacrament, Ministry, Formation, Youth,
  Fellowship, Outreach, Prayer, Other
- Category filters
- Collaborative editing: any signed-in member can edit any event, and the calendar shows who last changed it
- Live refresh of other members' changes

## Requirements

- Node.js 18.2 or newer (developed on Node 22). There are no third-party dependencies.

## Run it

```bash
npm start
```

Then open http://localhost:3000. Set `PORT` to change the port.

## Run the tests

```bash
npm test
```

## Configuration

| Variable         | Default                  | Purpose                                              |
| ---------------- | ------------------------ | ---------------------------------------------------- |
| `PORT`           | `3000`                   | HTTP port                                            |
| `DATA_FILE`      | `data/db.json`           | Where users, sessions and events are stored          |
| `SECURE_COOKIES` | unset                    | Set to `1` when serving over HTTPS so cookies are marked `Secure` |

## Data and backups

All data lives in one JSON file (`data/db.json`). It is written atomically, but there is no
automatic backup. Copy that file regularly. It is suitable for a single parish or small group.
For larger deployments, move the storage layer to a database such as PostgreSQL or SQLite.

## Deploying

- Run behind HTTPS (for example a reverse proxy such as Caddy or nginx) and set `SECURE_COOKIES=1`.
- Keep the `data/` directory outside any public web root, and back it up.
- Accounts are not email-verified yet. Anyone can register with any address. If that matters
  for your parish, add an email confirmation step before go-live.

## Project layout

```
server.js            HTTP server, JSON storage, auth and the events API
public/index.html    Page structure
public/styles.css    Theme and layout
public/app.js        Calendar UI, live refresh, event dialog
test/api.test.js     API tests (node:test)
```

## API overview

| Method | Path                 | Auth | Description                        |
| ------ | -------------------- | ---- | ---------------------------------- |
| POST   | `/api/register`      | no   | Create account (name, email, password) |
| POST   | `/api/login`         | no   | Sign in                            |
| POST   | `/api/logout`        | no   | Sign out                           |
| GET    | `/api/me`            | yes  | Current user                       |
| GET    | `/api/events`        | yes  | All events and the category list   |
| POST   | `/api/events`        | yes  | Create an event                    |
| PUT    | `/api/events/:id`    | yes  | Update an event                    |
| DELETE | `/api/events/:id`    | yes  | Delete an event                    |
