# Cloudflare setup

Everything server-side lives on your human's Cloudflare account:
- the Worker;
- its database (D1) and photo bucket (R2);
- the login gate for the phone page (Access);
- optionally, photos by email (Email Routing);
- optionally, notes by text message (Telnyx).

Every step marked **Ask** is a stop-and-ask point ([CLAUDE.md](../../CLAUDE.md#stop-and-ask-points)).
Your human does every login. Only config and secrets change, never code.

Placeholders used below:
- `<your-domain>`: a domain on your human's Cloudflare account.
- `<your-worker-host>`: the one hostname the Worker answers on, for example `home.<your-domain>`.
  It must be a name with no DNS record yet ([Create D1 and R2](#create-d1-and-r2), step 3).

All of these are household data. They go in gitignored files (`wrangler.jsonc`, `private/`), never
in git.

## Before you start

- **A domain on Cloudflare DNS.** Access, the Worker's custom hostname and Email Routing all need
  one. A new domain costs money, so **Ask**.
- **The Google setup is done**, up to and including the service-account key in
  `private/sa-key.json` ([google.md](google.md)).
- **Install the tools.** Run `npm ci` in the repo root.
- **Sign in.** `npx wrangler login` opens a browser for your human to approve. **Ask.**

## Plan

- **Tested on Workers Paid** ($5 a month). The reference deploy runs there.
- **The Free plan hasn't been tested yet.** Don't tell your human it works on Free. What's known:
  - Free gives each invocation far less CPU time than Paid. The calendar sync and email parsing
    haven't been measured against that limit.
  - The sync writes one D1 statement per event in its 60-day window, per calendar. That hasn't been
    checked against D1's per-invocation limits on Free.
  - Homeboard uses 2 cron triggers. Free allows 5 per account.
- **If your human tries Free,** watch `npx wrangler tail` for CPU or D1 limit errors during a sync.
  Offer to report what you find (an issue, after your human says yes).
- **Emailed photos** use the Images binding. Every account starts on Images Free: 5,000
  transformations a month, and nothing says Workers Paid raises that. Photos uploaded from the phone
  page are resized in the browser and don't count.

## Create D1 and R2

**Ask**, then:

```bash
cp wrangler.example.jsonc wrangler.jsonc
npx wrangler d1 create homeboard
npx wrangler r2 bucket create <your-r2-bucket>
```

Keep the database name `homeboard`, because the migration scripts in `package.json` use it. Then
edit `wrangler.jsonc` (it's gitignored):

1. Set `database_id` to the ID `d1 create` printed, in place of `<your-d1-id>`.
2. Set `bucket_name` to `<your-r2-bucket>`.
3. Give the Worker its hostname: in the `routes` entry, put `<your-worker-host>` in place of the
   placeholder.

   ```jsonc
   "routes": [{ "pattern": "<your-worker-host>", "custom_domain": true }],
   ```

   - With `workers_dev` and `preview_urls` off, this custom domain is the Worker's only address.
     The hostname has to be on a zone in your human's Cloudflare account. The deploy sets it up.
   - **Required: keep `"workers_dev": false`**, and `"preview_urls": false`. A `*.workers.dev` URL
     would have no Access in front of it, so it would be a second way in to keep shut.
   - **Pick a hostname that has no DNS record yet.** Before the first deploy, your human checks
     the zone's DNS records page. If `<your-worker-host>` is already there (a home server, say),
     pick another name. If a deploy ever reports conflicting DNS records or offers to update them,
     stop and ask; never let it repoint an existing record.
4. Leave `triggers.crons` exactly as it is. The strings must match `src/crons.ts`.
5. Keep the `images` binding if your human wants photos by email. Without it, emailed images are
   skipped.
6. Leave `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` for the [Access](#access) step.

## Secrets

The Worker takes up to three secrets; the names come from `.dev.vars.example` and `src/env.ts`.
**Ask** before each one. Pipe values in from `private/`, or let your human type them at the prompt
in their own terminal, so they never show on screen or in shell history.

```bash
npx wrangler secret put GOOGLE_SA_KEY_JSON < private/sa-key.json
```

- `GOOGLE_SA_KEY_JSON` is the service-account key JSON. It's required.

```bash
printf '%s' "$(openssl rand -hex 16)" > private/ntfy-topic.txt
npx wrangler secret put ALERT_NTFY_TOPIC < private/ntfy-topic.txt
```

- `ALERT_NTFY_TOPIC` is optional. It's the [ntfy.sh](https://ntfy.sh) topic that frame-health and
  sync alerts are posted to. Without it, alerts are only logged.
- Anyone who knows the topic can read it, so treat it as a secret. Your human subscribes to it in
  the ntfy app by opening `private/ntfy-topic.txt` themselves.
- Alert messages say what's wrong, never which frame or calendar.

```bash
npx wrangler secret put ACCESS_ALLOWED_EMAILS < private/access-emails.txt
```

- `ACCESS_ALLOWED_EMAILS` is optional, and **recommended**: a comma-separated list of the adults'
  email addresses. Your human writes it to `private/access-emails.txt` themselves, or runs
  `npx wrangler secret put ACCESS_ALLOWED_EMAILS` in their own terminal and types it at the prompt.
  An agent's shell has no terminal for that hidden prompt, so don't run the bare command there.
- When it's set, the Worker refuses (403) any Access identity that isn't on the list, even one the
  Access policy let in. It's a second lock behind the [Access](#access) policy, in case that
  policy is ever widened by mistake.
- Matching ignores case. Unset, or with no entries, the Worker trusts the Access policy alone.
- The code also reads it as a plain var. A secret keeps the addresses out of `wrangler.jsonc`.

Notes:
- On a first setup the Worker may not exist yet. If wrangler offers to create a Worker named
  `homeboard` to hold the secret, **Ask**, then accept.
- `npx wrangler secret list` shows the names, never the values. It should list
  `GOOGLE_SA_KEY_JSON` and, if set, `ALERT_NTFY_TOPIC` and `ACCESS_ALLOWED_EMAILS`. Nothing else.
- **Required: `DEV_BYPASS_ACCESS` belongs only in your local `.dev.vars`.**
  - Never set it as a Worker secret or var.
  - Never upload `.dev.vars` with `wrangler secret bulk`: that would carry it along.
  - The Worker only honours it for requests addressed to localhost, but it has no business on the
    deployed Worker at all.

## Access

The phone page and its API sit behind Cloudflare Access. The frame has no login, so its paths stay
outside it. Every step here is **required**. **Ask** before each one; your human works in the
Cloudflare Zero Trust dashboard.

1. **Team name.** The first time, Zero Trust asks for a team name. That gives the team domain
   `<team>.cloudflareaccess.com`.
2. **Login method.** Pick how the adults sign in:
   - **One-time PIN:** a code sent by email. It's only as safe as the policy in step 4, which must
     name each adult's address.
   - **Google:** this needs a Google OAuth client, and Cloudflare's dashboard walks through it.
3. **The application: on `/app*` and `/api/app/*` only.** Add a **self-hosted** application with
   exactly these two destinations:
   - `<your-worker-host>/app*`
   - `<your-worker-host>/api/app/*`

   Never protect `/display*`, `/api/display/*`, `/api/pair/*` or `/api/health`. The frame has no
   way to log in.
4. **The policy: individual emails only.** One **Allow** policy whose include rule lists each
   adult's email address, one by one.
   - **Never** "Everyone".
   - **Never** a rule that admits anyone who can get a one-time PIN.
   - **Never** a whole email domain, even your own.
5. **The cookie.** In the application's cookie settings:
   - set **SameSite** to **Lax** (the default is None);
   - turn **HttpOnly** on.

   The Worker also refuses cross-site writes (`src/auth/sameOrigin.ts`), but the cookie shouldn't
   go along with one in the first place.
6. **The Worker's settings.** Copy two values into `wrangler.jsonc` `vars`:
   - `ACCESS_TEAM_DOMAIN`: `<team>.cloudflareaccess.com`, with no `https://`;
   - `ACCESS_AUD`: the application's Audience (AUD) tag.

   The Worker checks every `/api/app/*` request's Access token against both. If either is missing,
   it answers 500.
7. **Rate limiting on `POST /api/pair/start`.** In the zone's WAF, add one rate-limiting rule:
   URI Path equals `/api/pair/start` (and request method `POST`, if the form offers it; the route
   takes nothing else); counted per IP; more than **5 requests per 10 seconds**; action **Block**
   for 10 seconds or longer (on the Free plan, 10 seconds is all it offers). A frame waiting on the
   phone asks at most once every 10 s, so this never blocks your own. Cover only that route, unless you
   turn on [texting a note](#text-a-note-telnyx-optional) on the Free plan, which widens this rule.
   - Arming already refuses every start outside the 10-minute window a parent opens on the phone
     ([Pair the frame](#pair-the-frame)).
   - The rule slows someone flooding starts inside the window. A flood could keep pushing your
     frame's code out before you type it.
   - Don't put the rule on `/api/pair/status`. While a code is showing, the frame polls it every
     3 s, and a limit there could block your own pairing.

## Deploy

**Ask** before each command. Both change your human's Cloudflare account.

```bash
npm run db:migrate:remote
npm run deploy
```

- `db:migrate:remote` applies the files in `migrations/` (0001 to 0010 today) to the `homeboard`
  database.
- **Migrate first, then deploy, every time.** A Worker deployed ahead of its migrations fails on
  the columns it expects. Pairing needs 0006, adding an event from the fridge needs 0007, and
  texted notes and the fast notes check need 0008 and 0009, and marking a note done needs 0010.
- `deploy` runs `vite build`, then `wrangler deploy`.
- After any change to `wrangler.jsonc`, run `npm run deploy` again.

Check it. These are read-only. Save the bare hostname once in `private/hb-host.txt` (no
`https://`, no path; frame.md Step 6 uses it too), so it stays off the command line:

```bash
curl -s "https://$(cat private/hb-host.txt)/api/health"
curl -s -o /dev/null -w "%{http_code}\n" "https://$(cat private/hb-host.txt)/api/display/state"
curl -s -o /dev/null -w "%{http_code}\n" "https://$(cat private/hb-host.txt)/api/app/settings"
curl -s -o /dev/null -w "%{redirect_url}\n" "https://$(cat private/hb-host.txt)/api/app/settings" | grep -c 'cloudflareaccess\.com/'
```

- The first prints `{"ok":true,"version":"0.1.0"}`.
- The second prints `401`: no device cookie. A `302` means Access covers a frame path; fix the
  application's destinations.
- The third prints `302` and the fourth `1`: Access sent the request to its login page. A `401`
  there came from the Worker itself, which means Access isn't in front of `/api/app/*`. Stop and
  fix Access.
- Opening `https://<your-worker-host>/app/` in a browser asks for the Access login first, then
  shows the phone page.
- **If Cloudflare Web Analytics is on for the zone,** Cloudflare injects its beacon script into the
  pages, and the display page's Content Security Policy blocks it on purpose. A console error about
  `static.cloudflareinsights.com` on the frame is expected and harmless.

### Required controls

These aren't tips. Go through the list with your human after the first deploy, and again after any
change to Access, the WAF or `wrangler.jsonc`. **Don't pair a frame until every line holds.**

- [ ] `wrangler.jsonc` has `"workers_dev": false` (and `"preview_urls": false`), and its
      `routes` custom domain is the only hostname.
- [ ] Access covers `<your-worker-host>/app*` and `<your-worker-host>/api/app/*`, and nothing else.
- [ ] The Access policy lists individual email addresses only: no "Everyone", no rule that admits
      anyone with a one-time PIN, no whole email domain.
- [ ] The Access cookie has SameSite **Lax** and **HttpOnly** on.
- [ ] A rate-limiting rule covers `POST /api/pair/start` (per IP, 5 per 10 s, Block), and not
      `/api/pair/status`.
- [ ] `npx wrangler secret list` shows no `DEV_BYPASS_ACCESS`, and `wrangler.jsonc` has none under
      `vars`.
- [ ] If texting a note is on: a rate-limiting rule covers `POST /api/sms/telnyx` (per IP, Block;
      on the Free plan it is the pair/start rule, widened), and `/api/sms/telnyx` is not under the
      Access paths ([Text a note](#text-a-note-telnyx-optional)).
- [ ] If email-in is on: exactly the one address from the Settings tab routes to the Worker, and
      there's no catch-all ([Email routing](#email-routing-optional)).

Recommended as well: `ACCESS_ALLOWED_EMAILS` set to the adults' addresses ([Secrets](#secrets)).

Then set it up on the phone page: people, calendars, location, time zone and **Sync now**
([google.md](google.md#add-the-calendars-to-homeboard)). Photos can be added on the Photos tab.

## Pair the frame

**Don't arm pairing until every line of [Required controls](#required-controls) holds.**

The screen is the frame (after [hack night](frame.md#hack-night)) or, until then, desktop Chrome
at 1280×800. In Chrome, open DevTools, turn on the device toolbar and set it to 1280 × 800.

Pairing has to be **armed from the phone first**. A frame can only ask for a code during a
10-minute window that a parent opens.

1. **Open the display.** Open `https://<your-worker-host>/display/` on the screen.
   - Until pairing is armed, it shows **Pair this frame** and "On your phone, open Devices and tap
     Pair a frame." It asks again by itself every 10 s.
2. **Arm pairing.** On the phone page, go to **Devices** and tap **Pair a frame**.
   - That opens the window: "Pairing is open. N min left."
   - Within about 10 s, the screen shows a 6-character code.
3. **Check who's asking before you approve.** The Devices page lists each pending request: "A frame
   asked … ago from" a country and network ("an unknown network" when neither is known).
   - It should be one request, from your own home's network.
   - If it says more than one frame is asking, enter only the code your own frame shows.
   - Don't write the code down, film it or post it.
4. **Approve.** Enter the code from the screen and a frame name, then tap **Approve**.
   - Within a few seconds, the screen reloads into the calendar.

What the window allows:
- **One arming pairs one frame.** Approving closes the window and drops every other pending code.
  - A second frame needs a new tap on **Pair a frame**.
  - A failed approval (a wrong or expired code) leaves the window open.
- **A code lasts 10 minutes** from when the frame asked. The form stays while a frame is asking,
  even after the window runs out.
- **Outside the window,** the Worker refuses every request for a new code.

How the pairing works:
- The screen now holds a long-lived, HttpOnly device cookie. D1 keeps only its SHA-256.
- To cut a screen off, use **Revoke** on the Devices tab. The screen loses access at its next
  request and has to pair again.
- A desktop browser that stood in for the frame holds a working device cookie too. Once the real
  frame is paired, **Revoke** the stand-in on the Devices tab.
- The Devices tab also shows each frame's last-seen time, temperature, uptime and a 7-day soak
  summary.

## Email routing (optional)

Family members email photos to a secret address, and they show on the fridge. This needs the
domain on Cloudflare DNS, the `images` binding, and a first deploy (so the Worker exists to route
to).

**How mail is trusted.** The Worker can't see SPF or DKIM results. Email Routing rejects mail that
fails both before the Worker runs. A message is accepted only when all three of these hold
(`src/email/ingest.ts`):
1. it was sent to the secret address;
2. its envelope sender is on the allowlist;
3. its header From is that same allowed address.

Every refusal gets the same reply, "Not accepted".

**The address works like a password.** Anyone who has it, plus one allowed sender's address, can
put a picture on the fridge. A sender domain with a weak DMARC policy makes that sender's address
easier to forge. So share the address with family only, and never post it.

**The Worker makes the address.** It's `fridge-` plus 26 random characters (130 random bits), at
your domain. You can't type your own: the Worker refuses a typed address.

Steps, each one **Ask**. Steps 3 and 6 are **required**, not optional extras:

1. **Turn on Email Routing (Ask).** It makes Cloudflare the mail server for the domain you pick.
   First your human checks the zone's DNS records page for MX records.
   **If `<your-domain>` already receives email somewhere else** (it has MX records for Google
   Workspace, iCloud, Fastmail and so on), don't turn Email Routing on for it: that would cut the
   existing mail off. Use a subdomain that gets no other mail instead, for example
   `fridge.<your-domain>` (Email Routing can be turned on for a subdomain), and enter that
   subdomain as the **Domain** in step 2.
2. **Generate the address.** On the phone page → **Settings → Email photos to the fridge**, it says
   "Email-in is off."
   - Your human enters the domain from step 1 (`<your-domain>`, or the subdomain) under
     **Domain** and taps **Turn on email-in**.
   - The page then shows the address, with **Copy**.
   - Your human copies it straight into the next step. It isn't needed anywhere else, so don't save
     it in a file or paste it into chat.
3. **Route exactly that address to the Worker.** In Email Routing, create a custom address with that
   value and the action **Send to a Worker** → `homeboard`.
   - No catch-all, and no other address routed to the Worker.
   - If the domain already has a catch-all, it must not send to `homeboard`.
4. **Add the senders.** On the same Settings tab → **Photo senders**, list each address that will
   send photos, one per line.
5. **Test it.** Email a photo from an allowed address. The Photos tab's log shows what became of it.
6. **Share the address with family only.** If it leaks, rotate it:
   - tap **New address** (after a confirmation). That turns the old address off at once;
   - change the Email Routing route to the new address, so there's still exactly one;
   - give family the new one.

   An address that wasn't made by the Worker shows "Weak: make a new one". Tap **New address** to
   replace it.

Limits and known issues:
- At most 10 images per message, each up to 20 MB, in a message of up to 25 MiB.
- The Images binding resizes each image to fit 1280×800 and turns it upright.
- Past the monthly Images allowance, the log says `transform quota`.
- **If the log says `unusable output: progressive JPEG`,** the Images binding is returning a JPEG
  the frame can't take. Config can't fix this; it needs a code change. Tell your human, and offer
  to open an issue.

## Text a note (Telnyx, optional)

Family members text a short note to one phone number, and it shows as a sticky note on the fridge
board within about 5 seconds. This needs a first deploy (Telnyx must reach the Worker) and a Telnyx
account. Telnyx is a separate company with its own account and bill. **Every Telnyx step is your
human's, and each one is an Ask.** They do the sign-up, the identity checks, the card and the
purchase themselves. Don't type their password or card, and don't buy anything for them.

**How a text is trusted.** Telnyx posts each incoming text to `POST /api/sms/telnyx`. That route is
outside Access (Telnyx can't log in) and outside the device cookie, so it has its own guard
(`src/routes/sms.ts`). A text becomes a note only when all of these hold:
1. `TELNYX_PUBLIC_KEY` is set (otherwise the route answers 404 and texting is off);
2. the body is at most 64 KB, and its Ed25519 signature checks out
   (`telnyx-signature-ed25519` over `<timestamp>|<body>`), with a `telnyx-timestamp` within 5
   minutes of the Worker's clock;
3. the text was sent to your Telnyx number, from a number on the sender list;
4. Telnyx's event id hasn't been seen before (Telnyx retries, so one text makes one note);
5. the sender has made fewer than 30 notes this hour.

Anything else is dropped: the Worker answers 200 with an empty body, and the sender gets no reply.
A bad or missing signature, a body over the 64 KB cap (declared or streamed) and a stale or
future timestamp each get 401 with an empty body. Logs show phone numbers as only their last
two digits, and never the text of a dropped message. A note is cut at a word with "…" past 140
characters, and a texted note stays until it expires, or for a week at most. Checking a note off
on Home (with the check box at its top right) or tapping **Done** on the phone page's Note tab
doesn't delete it: it stays on the board, struck through and signed ("✓ Done by alex · 7:10pm", or
"✓ Done · …" from Home), for 24 hours, then leaves on its own. Open notes take the fridge's slots
first, and unchecking a note past its expiry gives it 24 hours more. The Board can't be tapped.
Only **Clear** on the phone page deletes a note; the fridge never can.

**Spoofing is possible.** Anyone who can fake an allowed sender's caller ID can put a fake note on
the fridge. Nothing else is read or written, and the 140-character cap and the hourly limit bound
it. Tell your human, and keep the sender list short.

**What Telnyx costs, and what its Trial account does.** A local number costs about $1 a month.
- A **Trial** account accepts texts from only one phone: the one verified at sign-up. Texts from any
  other number are dropped silently, with no error anywhere. One sender is fine on Trial.
- **Two or more senders need a Paid account.** When this was written, upgrading made Telnyx ask
  for two-factor sign-in, a verified mobile number, a service address and a card payment. That may
  change.
- A Trial number is taken back **after 30 days** unless the account is upgraded.

Steps, in order:
1. **Create a Telnyx account (Ask).** Your human signs up at telnyx.com. Use Trial for one sender,
   and upgrade to Paid for two or more (see above).
2. **Buy one local number that can receive texts (Ask).** Your human picks it in the Telnyx portal
   (Numbers, then Search and buy; Telnyx moves its menus around, so go by the names), with SMS turned on. It's about $1 a month, so **state the cost
   and wait for a yes before the purchase.** Your human saves the number only for step 6; it's
   household data, so it doesn't go in a file in the repo or in chat.
3. **Create a messaging profile (Ask).** In the portal's Messaging section, add a profile. Set its
   webhook URL to `https://<worker-host>/api/sms/telnyx`, with `<worker-host>` your Worker's one
   hostname. Under the profile's allowed destinations, allow only the **United States**: nothing is
   ever sent, so no other country is needed.
4. **Attach the number to the profile (Ask).** In the portal, assign the number to that messaging
   profile.
5. **Put the account's public key in the Worker config (Ask).**
   - Your human copies the account's public key from the Telnyx portal. It has usually been under
     Account settings, then Keys and credentials, then Public key, but go by the names, as in step 2.
     The thing to find is the **public key**, a base64 string of 44 characters ending in `=`. It
     isn't secret, but it belongs to this account. If the portal offers a webhook API version for
     the messaging profile, keep it on 2: the Ed25519 signature is a version 2 feature.
   - Add it to `vars` in `wrangler.jsonc`, which is gitignored:
     `"TELNYX_PUBLIC_KEY": "<telnyx-public-key-base64>"`. Then **Ask**, and run `npm run deploy`.
     This is a config change, not a code change.
   - **Required, with it (Ask):** a rate-limiting rule that covers `POST /api/sms/telnyx`, per IP,
     action **Block**, in the zone's WAF. Check your zone's plan in the dashboard first, because what
     a rule can do depends on it.
     - **On the Free plan** (one rate-limiting rule, and a 10-second period), don't add a second
       rule. Edit the `POST /api/pair/start` rule from [Access](#access) step 7 so its expression matches
       both routes: URI Path equals `/api/pair/start` **or** URI Path equals `/api/sms/telnyx`, and
       method equals `POST`. Keep its threshold and period as they are (5 requests per 10 seconds).
       This is one household's texts, so that is ample, but it is a guess about Telnyx's traffic, not
       something measured.
     - **On Pro and up**, a separate rule for `/api/sms/telnyx` is fine. Pick a threshold and period
       the plan offers.
     - Cover only those routes, and keep them outside the Access paths.
6. **Enter the number and the senders.** On the phone page → **Settings → Text a note**, your human
   enters the Telnyx number and, under **Who can text a note**, each sender's phone number and a
   display name of up to 20 characters (up to 10 senders; no two the same name). The page says,
   "Only these numbers can put a note on the fridge. Texts from any other number are ignored."
   - Numbers are stored in D1, through the phone page only.
7. **Test it.** Have each sender text the number. The note should show on the fridge board within
   about 5 seconds. Then text the number from a phone that is **not** on the list: nothing should
   show, and that sender gets no reply. If a note doesn't show, check in this order: the number and
   the sender are entered with their country code; the profile's webhook URL is exact; on Trial,
   the sender is the account's one verified phone; the Worker was redeployed after step 5.

The fridge checks for new notes every 3 seconds while the screen is on and not dark at night, so a
texted note shows quickly. Each check reads two D1 rows: the device cookie lookup in `deviceAuth`
and the notes revision row. That is up to about 28,800 checks and 57,600 rows read a day, well
inside the 5 million rows a day that D1's Free plan allowed when this was written. (About once a
minute the device's last-seen time is also written.)

To turn texting off, remove `TELNYX_PUBLIC_KEY` and deploy again: the route answers 404. To cut off
one person, remove them from **Who can text a note**.
