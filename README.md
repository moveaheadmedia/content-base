# Content Base

Content Base is how the Move Ahead Media content team books, schedules and tracks content.
It is the agreed mix of **ClickUp for the work** and **a small dashboard for the Content Team Admin**:

- **Account Managers** fill in one form (Request content). It creates the piece in ClickUp:
  a main task with the booking fields, plus one subtask per workflow step, each step waiting on
  the one before. It copies the approved template task (`86bcf3f2f`).
- **The Content Team Admin** works in this dashboard: new requests to schedule, each writer's
  calendar and capacity, time off and holidays, reports, and settings. Scheduling a piece picks
  the writer and the dates, and the dashboard writes them into ClickUp.
- **Everyone else works in ClickUp**: writers (as guests), the Links team, content QC, and AMs for
  their review and client steps. ClickUp's own notifications tell each person when it is their turn.

```
AM ──form──▶ Content Base ──API──▶ ClickUp task + 11 steps ──▶ content team notified (review step)
                 ▲                                                    │
Content Team Admin: choose writer + dates ──API──▶ writer step assigned, later steps dated and assigned
                 │
         reports, writer calendar, time off  ◀── read back from the ClickUp list
```

> The round 1 practice version (made-up data in the browser, GitHub Pages) is replaced by this
> version. It needs the server below, so GitHub Pages can no longer host it.

---

## Who can do what

| | Content Team Admin | Account Manager | View only (e.g. management) |
|---|---|---|---|
| Request content | Yes (for any AM) | Yes (for themself) | No |
| See pieces | All | Only their own requests | All |
| Schedule (writer and dates) | Yes | No | No |
| Writers, clients, time off, holidays | Change | No | See |
| Reports, cost | Yes | No | Yes |
| Settings, people | Yes | No | No |

Writers never sign in here. They see only the ClickUp steps assigned to them.

**Signing in** works like the CM page: **Sign in with Google**, and **Settings → Access control** decides
who gets in. It has three lists: *Allowed email domains* (anyone on these domains, by default
moveaheadmedia.com, .com.au and .co.uk), *Allowed emails* (specific accounts outside those domains) and
*Admin accounts* (the Content Team Admins; always allowed). Everyone else who is allowed is an AM, unless
the People tab makes them view-only. Taking someone off the lists signs them out at once. The Google
OAuth client ID and secret are entered under Access control too (or set as `GOOGLE_CLIENT_ID` /
`GOOGLE_CLIENT_SECRET`); the page shows the redirect URI to add to the client in Google Cloud Console.
A password sign-in exists only for accounts that have a password (the first admin from `ADMIN_PASSWORD`,
or `node server/cli.js reset-password`), to get in before Google sign-in is set up.

## The workflow in ClickUp

Each request gets the subtasks of the approved template task, in order, each blocked by the one before:

| # | Team | Step | What Content Base does with it |
|---|---|---|---|
| 01 | AM | Book the content | Closed straight away: the form is the booking |
| 02 | Content | Review the brief, choose the writer, set the dates | Assigned to the content team when the request arrives (their notification); closed when the admin schedules |
| 03 | Writer | Write the content and submit it on this step | Assigned to the writer with start and due dates; the brief, guidelines and word count are written at the top |
| 04 | Links | Format the document, post the final link | Dated and assigned to the Links team |
| 05 | Content | QC, summary, hand over to the AM | Dated and assigned by the QC rota (language and weekday) |
| 06 | AM | QC and send to the client | Dated and assigned to the piece's AM |
| 07 | Client | Client reviews | Dated and assigned to the AM |
| 08–11 | (if client feedback) | Revision loop | Dated; AM, content team and writer as above |

Steps after the writer's step are dated from the writer's due date in working days (weekends and
holidays skipped), with the same spacing as the template. Steps someone already assigned in ClickUp
are left alone. Change a step's wording on the template task in ClickUp, then press
**Settings → Reload the template**; new requests use it from then on.

Booking fields filled on the main task: Client, Content Type, Language, Target Words, Account
Manager, Date Booked, AM Preferred Date, AM Latest Date, Ref (`C-0001`…), Notes, and when scheduled
Content Writer, Rate (per word) and Writer Cost. Brief Link, Content Link, Content Guideline and
Date Approved are used when the list has them (Settings can add them).

## How due dates are suggested

1. Each writer has a daily word limit for each weekday.
2. Weekends, public holidays and the writer's time off have no capacity.
3. Pieces already scheduled keep their ClickUp dates and use the days before their due date.
4. The suggestion is the first date the new piece's words fit, starting the next working day.
5. If the admin picks an earlier date that is already booked up, the dashboard lists the writer's
   pieces that would move later. With one tick, their dates move in ClickUp too. Their writer and AM
   are notified by ClickUp.

## Screens

- **Dashboard** (admin, view only): counts that need attention, new requests to schedule, late or at
  risk, the writer week (booked words against daily limits; past days show deliveries), writer due next.
- **Pieces:** every piece in the list with filters; the side panel shows the facts, the 11 steps with
  their people and dates (each links to ClickUp), the scheduler, and the history.
- **Request content** (AM, admin): the form. Client search, type, language (from the client), words,
  priority, brief link, preferred and latest date, notes. No writer or due date: the content team sets those.
- **My requests** (AM): their requests and where each one is.
- **Writers, Clients, Time off & holidays.**
- **Reports:** words requested and delivered per month (12 months), per writer (delivered, on time,
  late, cost), per client, per AM, per type and language; CSV download of every piece.
- **Settings:** ClickUp list and template, fields check, dropdown options check, import clients and
  writers from the ClickUp dropdowns, who gets each step (content team, main task owner, Links team,
  QC rota), people and passwords, activity log.

---

## Running it

Needs **Node 22.13 or newer** (Node 24 recommended). No `npm install`: nothing to install.

```bash
npm test              # automatic checks, including a full request → schedule run against a pretend ClickUp
npm run try           # the app on http://localhost:3000 with a pretend ClickUp list in memory
```

`npm run try` needs a first admin: add `ADMIN_EMAIL=you@example.com ADMIN_PASSWORD=at-least-10-chars`
in front of it the first time.

### Settings (environment variables)

See `settings.example` for the full list. The important ones:

| Variable | What |
|---|---|
| `CLICKUP_TOKEN` | ClickUp personal token of the account Content Base acts as. Only ever on the server. |
| `CLICKUP_LIST_ID` | The list that holds the pieces (can be changed later in Settings) |
| `CLICKUP_TEMPLATE_TASK_ID` | The approved template task, e.g. `86bcf3f2f` (can be changed in Settings) |
| `CLICKUP_TEAM_ID` | The workspace id (`9014737652`), for the member pickers |
| `APP_URL` | The public https address (turns on secure cookies) |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | The first Content Team Admin: added to Admin accounts, and a password account on the first start only |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional: Google sign-in from the environment instead of Settings |
| `DATA_DIR` | Where the SQLite database lives; put it on a volume |

### Deploying (Coolify)

Build from the `Dockerfile`, mount a persistent volume at `/data`, set the variables above, and
expose port 3000. Health check: `GET /api/health`.

Accounts from the command line inside the container:

```bash
node server/cli.js add-user --email name@moveaheadmedia.com --name "Name" --role admin|am|viewer
node server/cli.js reset-password --email name@moveaheadmedia.com
node server/cli.js list-users
```

### First-time set-up checklist (Settings)

1. **ClickUp and workflow:** check the list is found, the required fields are present, and the 11
   steps were read from the template.
2. **Import clients and writers from ClickUp** (from the Client and Content Writer dropdowns), then
   give each writer their ClickUp account (guest), daily word limits, languages and rate, and each
   client their content guidelines link and usual and backup writer.
3. **Who gets each step:** the content team, the Links team, and the QC rota.
4. **Access control:** set up Google sign-in, check the allowed domains, add the admin accounts.
5. **People:** add the AMs ahead of their first sign-in (or edit them afterwards) to link their ClickUp
   account and their name in the Account Manager field.

---

## For developers

| Path | What it does |
|---|---|
| `server/index.js` | Starts the server; first admin; periodic ClickUp sync |
| `server/app.js` | The JSON API (`/api/...`), who may call what, the page itself, security headers |
| `server/service.js` | Local copy of the ClickUp list, pieces, and the background jobs that write to ClickUp (resumable: a failed job continues where it stopped) |
| `server/clickup.js` | ClickUp API client: about 90 calls a minute, retries on rate limits and errors |
| `server/workflow.js` | The steps (from the template task, or the built-in copy), date chaining, texts written into ClickUp |
| `server/pieces.js` | Turns ClickUp tasks into pieces; the field names Content Base reads and writes |
| `server/db.js` | SQLite (people, sessions, writers, clients, time off, holidays, settings, jobs, history, the list copy) |
| `server/auth.js` | Passwords (scrypt), sessions (HttpOnly cookie), sign-in limits |
| `server/access.js` | Access control rules and Google sign-in (OpenID Connect with PKCE) |
| `server/fake-clickup.js` | A pretend ClickUp for tests and `npm run try` |
| `assets/js/` | The page: `app.js` (frame, roles), `store.js` (data from `/api/state`), `schedule.js` (due-date rules), `views/` (one file per screen) |

Good to know:
- **Dates:** ClickUp keeps a date-only value as 04:00 in the creator's time zone, so dates are always
  read in Asia/Bangkok (`TEAM_TIMEZONE`) and written as 12:00 UTC.
- **Dropdown options:** ClickUp's API cannot add options to an existing dropdown. A new client, writer
  or AM must be added as an option in ClickUp by hand; Settings lists the missing ones. Until then the
  field stays empty on new tasks, and the name is still in the task name and description.
- **Sync:** the list is re-read in full every 30 minutes and in between only what changed (on page
  loads at most every 30 seconds, and every 5 minutes in the background). **Refresh from ClickUp**
  does it at once.

## Rules that keep this safe

- **No real client, writer or staff details in this code.** The repository is public. Real data lives
  in ClickUp and in the app's database.
- **The ClickUp token is only ever an environment variable on the server.** Never commit it; never put
  it in the page.
- AMs only see their own requests; writers have no account here and see only their own ClickUp steps.
