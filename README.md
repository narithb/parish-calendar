# Community Master Calendar

A shared master calendar for a community, parish or neighbourhood group. Anyone can:

- **Add an event** with a title, event type, date, times, location and details
- **Sign up** for an event by entering their name, and optionally an email and phone number
- **Post a comment** in the sidebar

No account is needed. Organizers sign in with one shared password to remove events,
sign-ups and comments, and to see contact details. Everyone else sees names only.

## Run it

Requires Node.js 18.2 or newer. There are no third-party packages.

```bash
ADMIN_PASSWORD='choose-a-strong-password' npm start
```

Then open http://localhost:3000.

Without `ADMIN_PASSWORD`, the calendar still works for visitors, but organizer sign-in is disabled.

## Run the tests

```bash
npm test
```

## Configuration

| Variable         | Default        | Purpose                                                              |
| ---------------- | -------------- | -------------------------------------------------------------------- |
| `ADMIN_PASSWORD` | unset          | Password for organizer sign-in. Required to remove items or see contact details. |
| `PORT`           | `3000`         | HTTP port                                                            |
| `DATA_FILE`      | `data/db.json` | Where events, sign-ups, comments and sessions are stored             |
| `SECURE_COOKIES` | unset          | Set to `1` when serving over HTTPS so the sign-in cookie is marked `Secure` |
| `TRUST_PROXY`    | unset          | Set to `1` when behind a reverse proxy, so rate limits use the real visitor address |

## Privacy and safety

- Email and phone numbers are only returned to signed-in organizers. The public calendar returns names only.
- The sign-up form says that contact details are used only to contact people about the event.
- Organizer sessions expire after 12 hours. Five wrong passwords from one address lock sign-in for 15 minutes.
- Each address can make at most 60 changes per minute.
- A hidden "website" field catches simple automated spam. Real visitors never see it.
- Anyone can add events and comments, so organizers should check them and remove anything inappropriate.
- Visitors cannot remove their own sign-up or comment. Ask an organizer to do it.

## Deploying

- Run behind HTTPS, for example with a hosting service that provides it. Set `SECURE_COOKIES=1`.
- Set `ADMIN_PASSWORD` in the hosting service's environment settings, not in the code.
- Keep `data/` on persistent storage, and back up `data/db.json` regularly. It holds every sign-up's contact details.

## Project layout

```
server.js            HTTP server, JSON storage, sign-ups, comments and organizer sign-in
public/index.html    Page structure and dialogs
public/styles.css    Theme and layout
public/app.js        Calendar, sign-up and comment interface
test/api.test.js     API tests (node:test)
```

## API overview

| Method | Path                                   | Who          | Description                                |
| ------ | -------------------------------------- | ------------ | ------------------------------------------ |
| GET    | `/api/calendar`                        | anyone       | Events, sign-up names, comments, event types |
| POST   | `/api/events`                          | anyone       | Add an event                               |
| POST   | `/api/events/:id/signups`              | anyone       | Sign up for an event                       |
| POST   | `/api/comments`                        | anyone       | Post a comment                             |
| POST   | `/api/admin/login`                     | organizers   | Organizer sign-in                          |
| POST   | `/api/admin/logout`                    | organizers   | Organizer sign-out                         |
| DELETE | `/api/events/:id`                      | organizers   | Remove an event                            |
| DELETE | `/api/events/:id/signups/:signupId`    | organizers   | Remove a sign-up                           |
| DELETE | `/api/comments/:id`                    | organizers   | Remove a comment                           |
