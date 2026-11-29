# Google setup

The Worker reads the household's calendars as a **Google service account**: a robot Google
identity with its own email address. Your human shares calendars with it the way they'd share with
a person. There is no OAuth login on the Worker, so nothing expires every 7 days.

Every step marked **Ask** is a stop-and-ask point ([CLAUDE.md](../../CLAUDE.md#stop-and-ask-points)).
Your human does the console work and every login.

## Calendar inventory

Do this first, before the service account. Homeboard can only show what lives in a Google calendar
or an ICS feed. Ask your human, for each adult:

1. **Which calendar do they actually add events to on their phone?**
2. **On an iPhone, where do new events land?** Apple Calendar often defaults to iCloud, which a
   Google service account can't read. Switch the default once: **Settings → Apps → Calendar →
   Default Calendar →** their Google calendar. If no Google calendar is offered, their Google
   account isn't in Apple Calendar yet; they add it in the Calendar settings' accounts list first.
3. **Any calendars on a Google Workspace domain?** They follow that domain's sharing policy, which
   may not allow sharing outside it.
4. **Any employer calendars?** Leave them out unless the employer's own settings allow sharing.
   Never work around an employer's policy.
5. **Is there a shared calendar the household already uses for joint plans?** If so, it can be the
   Family calendar (below). If it can't be shared with the service account, it can still be read
   through its secret ICS address, read-only.
6. **Any read-only feeds for the fridge?** School, sports or holidays go in as ICS feeds.

Write the answer down by role, with no IDs in anything committed:
- each adult's personal calendar (read-only on the fridge);
- one **Family** calendar, which the fridge adds events to;
- any work calendars (usually shown as "Busy");
- any ICS feeds.

**The Family calendar.**
- If there isn't one, your human creates a new Google calendar (for example "Family"). One adult
  owns it and shares it with the other at "Make changes to events".
- Google's built-in family-group calendar works too; the reference deploy uses it.
- Everything added on the fridge goes there. The fridge adds events but never edits or deletes
  them; the phones stay the editors.

## Service account

**Ask** before each step. This was tested with a project on a **personal @gmail account**, with no
Workspace organization. A project under a Workspace organization follows that organization's
policies, and hasn't been tested.

1. Your human signs in to the Google Cloud console with the personal @gmail account and creates a
   new project.
2. They enable the **Google Calendar API** on it (APIs & Services → Library).
3. They create a service account (IAM & Admin → Service Accounts → Create service account). It gets
   its access from calendar sharing, not from project roles.
4. They create a JSON key for it: the service account → Keys → Add key → Create new key → JSON.
   The browser downloads the key file.
5. They move the file to `private/sa-key.json` in the repo root.
   - `private/` is gitignored, and so is any `*sa-key*.json` file.
   - Never open the key in chat, `cat` it or commit it. It reads every calendar shared with the
     service account.
6. Get the service account's email address (`<name>@<project>.iam.gserviceaccount.com`). It's on
   the console page, or print only that field:

   ```bash
   node -e 'console.log(require("./private/sa-key.json").client_email)'
   ```

The key later becomes the Worker secret `GOOGLE_SA_KEY_JSON`
([cloudflare.md](cloudflare.md#secrets)).

Two limits of a service account:
- It can't invite attendees.
- Events added from the fridge show the service account as their creator.

## Share your calendars

**Ask** before sharing each calendar. In Google Calendar on the web: Settings → the calendar under
"Settings for my calendars" → **Share with specific people or groups** → Add people → the service
account's email.

| Calendar | Permission to give | API role |
|---|---|---|
| Each personal calendar | **See all event details** (the PRD calls it "See event details") | `reader` |
| The Family calendar | **Make changes to events** | `writer` |
| A Filming calendar (optional, see [Display modes](#display-modes)) | **Make changes to events** | `writer` |

- Personal calendars stay read-only, so the fridge can never change them.
- Never give "Make changes and manage sharing".

**Collect each calendar's ID.** It's on the same settings page, under **Integrate calendar →
Calendar ID**.
- A primary calendar's ID is the owner's Gmail address. Other calendars end in
  `@group.calendar.google.com`.
- IDs are household data. They go into the phone page, never into git.

**ICS feeds.** Copy the feed's `https://` address.
- For a Google calendar that can't be shared, "Secret address in iCal format" under Integrate
  calendar gives a read-only feed.
- Treat any feed address as a secret: anyone who has it can read the calendar. The phone page only
  shows it in the edit form.

### Optional: test before deploying (the Phase 0 spike)

This proves the service account can read a personal calendar and write to the Family calendar.
**Ask** first: it adds an event named "Homeboard spike" to the Family calendar, then deletes it.

```bash
npm ci
npx tsx scripts/spike-calendar.ts --read "$(cat private/read-calendar-id.txt)" --family "$(cat private/family-calendar-id.txt)"
```

Your human saves each ID in its file under `private/` first, so the IDs stay off the command line.

- Expect `SPIKE OK`.
- It reads the key from `private/sa-key.json`. It prints counts and field names only, never an
  event title or a calendar ID.
- On a 403 or 404 it names the sharing step to check.
- If it fails after the insert, it says so; your human deletes the leftover event by hand.

## Add the calendars to Homeboard

This step comes after the deploy ([cloudflare.md](cloudflare.md#deploy)). On the phone page,
`https://<your-worker-host>/app/`:

1. **People:** add each person (name, initial, color). Names live only in D1.
2. **People → Calendars → Add calendar**, once per calendar:
   - **Type:** Google calendar or ICS feed;
   - **Calendar ID** or **Feed URL**;
   - **Name** and **Person**;
   - **Used for:** Everyday, or Filming mode only;
   - **On the fridge:** the display mode (below).
3. **The fridge can add events here:** tick it on the Family calendar only.
   - Only one calendar per use (Everyday, Filming) can take new events.
   - Only a Google calendar can; an ICS feed is read-only.
4. **Settings:**
   - set **Location** (latitude and longitude, for the weather);
   - set **Time zone** (the default is `America/Los_Angeles`);
   - press **Sync now**.

The sync also runs every 2 minutes by itself. Each calendar's card shows "Synced … ago", or
"Not syncing since …" with the error.

## Display modes

Each calendar has one, under "On the fridge":

| Mode | Phone page label | What the fridge shows |
|---|---|---|
| `full` | Full details | Title, time and location |
| `busy` | Busy only | The time block as "Busy", with no title or location |
| `hidden` | Hidden | Nothing. The sync skips the calendar |

- **Suggested:** personal calendars `full`, work calendars `busy`.
- Whatever the mode, an event marked private, or one with no title, shows as "Busy" (see
  [Private events](#private-events)).

**Filming mode** (phone page → Settings) is for filming the screen. Most households can skip it.
- It shows only calendars "Used for: Filming mode only" and demo photos.
- It hides other people's names (except the "Filming names"), locations and photo senders.
- It turns itself off after 4 hours.
- In Filming mode, adds from the fridge go to the writable Filming calendar. Without one, they're
  refused.

## Private events

- **What Google sends.** An event marked **Private** reaches a "See all event details" (`reader`)
  share with its details hidden. Google documents that the times come through and the title
  doesn't.
- **What Homeboard shows.** The event becomes "Busy", with no title or location, when any of these
  holds (`src/sync/normalize.ts`):
  - it's private or confidential;
  - it has no title;
  - it's on a `busy` calendar.

  ICS events with `CLASS:PRIVATE` or `CLASS:CONFIDENTIAL` get the same treatment.
- **Private and Free.** Google's Help Center says private events marked **Free** don't appear on
  the calendar at all, so expect them to stay off the fridge too.
- **Not yet verified on a real private event.** No private event was in the window when the
  reference deploy's spike ran ([docs/phase-0-results.md](../phase-0-results.md)). To check on your
  human's deploy, ask them to mark one upcoming event private, then:
  - run the spike again: it lists which fields came back for each private event; or
  - look at the fridge: the event should say "Busy".
