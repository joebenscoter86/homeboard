# Notes from your texts (iMessage, optional)

## The short version (for you, not your agent)

**What you get:** texts to your house show up on the fridge. Someone texts "we're out of
milk" and it becomes a sticky note on the board. A text with a plan in it ("dentist moved
to Thursday at 3") gets flagged as a calendar candidate for a human to approve. Nobody has
to open an app, and the messages never pass through a third-party cloud to get there.

**What you need:**

- A Mac that is **on and signed into iMessage** — it's the machine that already holds your
  texts, and this pattern reads them there.
- **Tailscale** (or a private network like it) on that Mac and on the machine your agent
  runs on. It's the only road the messages travel.
- **An always-on agent** — a program that runs by itself on a timer — **that is allowed to
  run the pull without asking you each time.** That standing permission is the one real
  qualifier for this whole setup. If a human has to approve every run, the notes arrive
  late or never, and the system dies in a week. The permission should cover exactly one
  job — pull new texts, pick out notes and plans, post them — and nothing more.

**How to use this doc:** hand it to your builder agent (Claude Code, Codex, whichever you
run) and tell it to follow it. This top section is for you. Everything below it — the
diagrams, the setup steps, and the spec for the one piece that has to be built — is
written for it.

---

Homeboard already takes notes two ways: from the phone page (`/app`), and by carrier text
message through Telnyx ([Text a note](cloudflare.md#text-a-note-telnyx-optional)). This guide
covers a third source: **the iMessages already on a household Mac.** A text like "we're out of
milk" or "dentist moved to Thursday" becomes a sticky note on the fridge, and a plan with a
date in it can be flagged as a calendar candidate — without anyone opening an app, and without
the message ever passing through a third-party cloud.

This is a pattern, not a Homeboard feature. Nothing in the Worker changes except the one
endpoint specified below: every note source ends at the same `notes` table in D1, with the
same rules (140 characters, an author name, an expiry). The rest of what you add lives
entirely on your own machines.

## How it works

```
 Your Mac (signed into iMessage)        Your private network          Your always-on agent
 ┌───────────────────────────────┐      ┌──────────────────┐          ┌────────────────────────┐
 │ Messages app → chat.db        │      │ Tailscale (or    │  poll    │ A scheduled process   │
 │            │                  │      │ any private      │ ───────▶ │ that runs unattended: │
 │ Read-only exporter: serves    │      │ network only you │          │ reads new texts,      │
 │ only messages newer than its  │      │ control)         │          │ picks out notes and   │
 │ watermark, plus a heartbeat   │      │                  │          │ plans, posts them to  │
 └───────────────────────────────┘      └──────────────────┘          │ the board (see below) │
        ▲ read-only, local                                           └───────────┬────────────┘
        └─ the exporter never writes, sends or deletes               notes ▼   │
                                                            Cloudflare Worker → D1 `notes`
                                                            → the frame's /display page
```

Three parts, each boring on purpose:

1. **A read-only exporter on the Mac.** A small program reads the local Messages database
   (`~/Library/Messages/chat.db`) and answers one HTTP request: "give me the messages newer
   than watermark N." It keeps its own watermark, so each message is handed over once. It also
   writes a heartbeat file (or answers a health check), so a silent exporter is visible instead
   of quietly stale. It binds **only to the private network interface** — never to the public
   internet, never to a hosted tunnel.
2. **A private network between the Mac and the agent.** Tailscale is the easy way; any
   tailnet-style private network you control works. This is the only road the messages travel.
3. **An always-on agent that pulls.** Anything that runs unattended on a schedule and is
   allowed to act without asking each time: a cron job, a launchd job, a script on a home
   server, or an AI agent runtime. It polls the exporter on an interval (15 minutes works
   well), scans the new texts for notes and plans, and posts what it finds to the board.
   "Without asking" is the one real requirement: if a human has to approve every run, the
   notes arrive late or never, and the system dies in a week. Give the agent standing
   permission for this one job — pull, scan, post — and nothing more.

## What the agent does with a text

Keep the rules small and written down, so the behaviour is predictable:

- **Short household facts become notes** ("out of milk", "the gate code changed"). The agent
  posts them to the board (see "Getting the note into Homeboard" below), so they land with
  the same 140-character limit and expiry as any other note.
- **Plans with a concrete date and time become calendar candidates**, not calendar events.
  Show them to a human first (an approval step in the agent, a list on the phone page —
  your choice), because a text thread is full of times that were proposed and never agreed.
  Only an agreed plan should reach the shared calendar. (This is the "capture → proposals"
  step the [PRD](../PRD.md) reserves for Phase 3; this pattern is one way to build it.)
- **Everything else is ignored.** The exporter hands over the household's message stream;
  the agent's filter is the privacy boundary as much as the network is. Decide up front
  which conversations are in scope (for example, only the household group thread) and say
  so in your setup notes.

## Getting the note into Homeboard

Notes converge on one place: the `notes` table in D1, written today by two routes in
`src/routes/`:

- `POST /api/app/notes` — the phone page's route, behind Cloudflare Access
  (`src/routes/notes.ts`).
- `POST /api/sms/telnyx` — the carrier-text webhook, guarded by Telnyx's signature
  instead of a login (`src/routes/sms.ts`).

Be honest with yourself about which one your agent can use:

- The app route expects an Access JWT **with an email claim**, and same-origin requests.
  That fits a person in a browser. A headless agent with a Cloudflare Access *service
  token* does not pass it as the code stands — service-token JWTs carry no email. Driving
  a logged-in browser session from the agent works, but it is fragile and hard to audit.
- The pattern this repo already trusts for machine senders is the Telnyx one: **a public
  webhook that verifies a signature and fails closed.** The clean way to wire an agent in
  is a sibling route modelled on `src/routes/sms.ts`, specified in the next section. That
  route does not exist yet — adding it is a small, ordinary code change, and it is the
  one piece of this guide that is a change to Homeboard rather than a use of it.

Until that route exists, treat this guide as the design for it: exporter, private network
and agent are yours to run today; the signed agent webhook is the missing brick.

### Spec: the agent webhook (not built yet)

> **Status: this endpoint does not exist.** This section is a spec to build from, not a
> description of shipped code. It is written so a builder — human or agent — can implement
> it without inventing any security decisions. Where it says "same as SMS," it means
> `src/routes/sms.ts`; copy its structure and its tests (`test/sms.test.ts`) rather than
> starting from a blank file.

**Route and mounting**

- `POST /api/agent/notes`, implemented in a new file `src/routes/agentNotes.ts` and
  mounted in `src/worker.ts` the way `smsRoutes` is (`app.route('/api/agent', …)`).
- Like the Telnyx webhook, this route is **public and not behind Access** — it cannot rely
  on a login, so every check below is its own guard, and every check **fails closed**:
  any failure is a rejection, never a fallthrough.

**The shared secret**

- One secret per deploy, named **`AGENT_WEBHOOK_SECRET`**, stored as a Worker secret
  (`wrangler secret put AGENT_WEBHOOK_SECRET`; `.dev.vars` locally). Never a `vars`
  entry in `wrangler.jsonc`, never committed, never logged.
- Generate it with real entropy: at least 32 random bytes, hex- or base64-encoded. The
  agent holds the same value in its own private config, outside any repo.
- **If `AGENT_WEBHOOK_SECRET` is not set, the route answers 404 to everything.** An
  unconfigured endpoint must look like no endpoint, not like an open one.

**Request format**

- Method `POST`, `Content-Type: application/json`.
- Headers:
  - `X-Agent-Id` — the sending agent's id (see the allowlist below).
  - `X-Timestamp` — Unix seconds, when the request was signed.
  - `X-Signature` — hex-encoded HMAC-SHA256, keyed with `AGENT_WEBHOOK_SECRET`, over the
    string `` `${timestamp}.${rawBody}` `` — the timestamp, a dot, and the exact raw
    request body, byte for byte.
- Body (JSON):

  ```json
  { "text": "out of milk", "author": "kitchen-agent", "idempotencyKey": "msg-88412" }
  ```

  - `text` — required. The note text, before trimming.
  - `author` — optional. Display name for the note; defaults to the allowlist entry's
    name for the sending agent id.
  - `idempotencyKey` — required. A stable id for the source message (the exporter's
    message id or watermark position works). Retries must reuse the same key.

**Verification, in order — reject on the first failure**

1. `AGENT_WEBHOOK_SECRET` is set; otherwise 404 (see above).
2. The signature verifies against the **raw** body (verify before parsing the JSON), using
   a constant-time comparison. Bad or missing signature → **401**.
3. The timestamp is within **300 seconds** of now (the same window `sms.ts` uses). Older
   or missing → **401**. Together with the signature this is the replay protection.
4. `X-Agent-Id` is on the **allowlist**: allowed agent ids and their display names live in
   the settings table, managed from the phone page, the same way the Telnyx sender
   allowlist does (`settings.smsSenders`). Not listed → **403**.
5. The body parses and `idempotencyKey` is present. Malformed → **400**.

**Note rules — identical to the existing paths**

- Trim the text and collapse each run of whitespace to one space; cut to **140
  characters** (code points), exactly as `sms.ts` does. Empty after trimming → drop.
- Expiry is fixed at **168 hours** from acceptance, like SMS.
- **Rate limit: 30 accepted notes per agent id per hour**, counted the way `sms.ts`
  counts per sender. Over the limit → **429**, and the note is dropped.
- Write the note with `createNote` (`src/db/repos.ts`) — the same write every other
  source uses. No new note shape, no new table for notes themselves.

**Dedupe**

- A new table, `agent_events`, mirroring `sms_events`: one row per accepted
  `idempotencyKey`. The note insert and the `agent_events` insert happen in the same
  batch, guarded so the note is written only if the key is not already present — the
  same insert-if-absent shape `sms.ts` uses.
- A retry with a key that was already accepted is **not** an error: answer **200** with
  `{ "ok": true, "duplicate": true }` and write nothing.

**Responses**

- Accepted: **200** `{ "ok": true }`.
- Duplicate: **200** `{ "ok": true, "duplicate": true }`.
- Bad/missing signature or stale timestamp: **401**. Agent not allowlisted: **403**.
  Malformed body or missing key: **400**. Rate limited: **429**.
- Rejections never include detail about which check failed beyond the status code, and
  never echo the submitted text.

**Logging**

- Outcome-only, mirroring `sms_log`: a table (or the same shape) recording time, agent
  id, and outcome (`accepted`, `duplicate`, or the drop reason). **Never log the message
  text, the signature, or the secret** — outcomes, not content, exactly as the Telnyx
  path does.

> **⚠️ Do not deploy this endpoint without the signature check.** The signature,
> timestamp window and allowlist are not decoration. An unsigned version of this route
> is a public form that lets anyone on the internet post notes to a family's fridge. If
> you are building this and the signature verification isn't working yet, the endpoint
> isn't finished — leave it unmounted.

## Requirements

- A Mac that is signed into iMessage and receives the household's texts (iPhone with
  iMessage on the same Apple account).
- Full Disk Access for the exporter process — macOS will not let anything read `chat.db`
  without it. Grant it to the smallest thing that needs it (the exporter, not a whole
  shell), in System Settings → Privacy & Security → Full Disk Access.
- Tailscale (or your private network of choice) on the Mac and on the agent's machine,
  in the same tailnet, with the exporter's port reachable only from that tailnet.
- An always-on agent or scheduler, awake when the Mac is, with standing permission to
  pull and post (see above).
- A deployed Homeboard, plus the signed agent webhook specified above (or a note path
  you have deliberately chosen and understood).

## Setup, at the pattern level

1. **Exporter first, network closed.** Write or adopt a read-only exporter: one endpoint,
   watermark in, newer messages out, heartbeat on a schedule. Run it bound to the Mac's
   tailnet address only. Test it from the Mac itself.
2. **Prove the road is private.** From the agent's machine, fetch the endpoint over the
   tailnet. Then confirm the same address is *not* reachable from the open internet or
   your LAN at large. If it answers off-tailnet, stop and fix the bind.
3. **Teach the agent the job.** One scheduled task: poll, scan against your written
   rules (which conversations, what counts as a note, what counts as a plan), post notes,
   hold plans for approval. Log what it posted and what it skipped, with message text
   kept out of the log.
4. **Start in approval mode.** For the first week or two, have the agent show you every
   candidate before posting. You will find the false positives (times proposed but never
   agreed are the classic one) in your own threads, not in a test fixture. Loosen it only
   when its judgement matches yours.
5. **Watch the heartbeat.** The exporter going silent — Mac asleep, exporter crashed,
   tailnet down — should be a visible alert, not a fridge that quietly stops updating.

## The privacy rule

**Message content never transits or rests in a third-party cloud.** Not a hosted repo,
not a paste service, not a cloud drive, not a queue you don't run. The path is: the Mac
that already holds the messages → your private network → your agent → your Homeboard
deploy. The board itself stores only the finished note (at most 140 characters), never
the thread it came from. If any step of your version of this pattern would copy message
content somewhere you don't control, that step is wrong, however convenient it is.

Two corollaries, both already Homeboard house rules: the exporter is **read-only** (it
cannot send, delete or mark anything read), and **logs record outcomes, not text** —
the same rule the Telnyx path follows in `sms_log`.

## Limitations, honestly

- **The Mac must be awake.** A sleeping Mac exports nothing. The heartbeat tells you it
  happened; it cannot prevent it. Power settings are your call to make, not the
  exporter's.
- **iMessage only.** The exporter reads the Messages database, so it sees iMessages.
  Green-bubble SMS texts appear there only if your carrier/iPhone setup relays them to
  the Mac (Text Message Forwarding); RCS is not in `chat.db` in any form you should
  count on.
- **It is a household tool, not a message archive.** The watermark moves forward; the
  agent sees each message once, as a stream. Anything it doesn't act on is gone from
  its world, by design.
- **Timestamps are the Mac's view.** A text that arrives while the Mac sleeps is
  exported when it wakes, with its original time — "new" means "new to the exporter."
- **One household, one Mac, one agent.** Like the rest of Homeboard, there is no
  multi-tenant version of this, and sharing an exporter between households would break
  the privacy rule's spirit even where it kept its letter.
