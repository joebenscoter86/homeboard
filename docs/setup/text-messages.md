# How a plan in a text gets onto the fridge

In the video, a friend asks about tennis and I say yes. **Muse checks my message
transcripts on my Mac twice a day.** When it finds a plan I've agreed to, it adds
the event to my Google Calendar. Homeboard syncs that calendar and shows the match
on the fridge.

That's my own automation. Installing Homeboard doesn't install Muse, read your
messages or schedule a scan. You can get the same event onto the board by adding
it to a connected calendar yourself.

The milk note takes a different route. Homeboard supports sticky notes from the
phone page and [texts sent to a dedicated Telnyx number](cloudflare.md#text-a-note-telnyx-optional).
**Turning existing iMessages into sticky notes is a proposal.** There's no Mac
exporter, scanning agent or agent webhook in this project.

## Try the calendar path today

1. [Connect a Google calendar](google.md) and [pair a display](cloudflare.md#pair-the-frame).
   A desktop browser works for the first test.
2. Paste this fictional conversation into your assistant. You don't need to give
   it access to Messages or Calendar.

   ```text
   Use only this example. A friend asks, “Tennis tomorrow at 3 pm?”
   I reply, “Yes, I'm in.” They add, “Maybe dinner afterwards?”
   Which plans did I agree to? Suggest a short calendar title and time.
   Ask me to confirm the date and time zone. Don't create events or send invitations.
   ```

3. Expect one suggestion for tennis. Dinner is still an idea. Confirm the date
   and time, then add Tennis to the connected calendar. Give Homeboard a few
   minutes to sync. If it's missing, check which account saved the event and
   whether that calendar is visible on the board.

## If you want a recurring scan

You need a separate assistant or scheduled job with permission to read selected
conversations. Check where it processes data before giving it access. The steps
below describe a setup you can build, separate from my personal configuration.

- Get agreement from participants. Start with one household thread and a test
  calendar. Keep other conversations out of the scan at the source.
- Start with **suggestions only**. Run twice a day if you want my cadence. Review
  the title, date, time zone and calendar before saving. A suggestion, a reaction
  or someone else's acceptance alone doesn't commit you.
- If you later authorize automatic calendar entries, limit them to clear agreements
  by you. Ask about uncertain dates, cancellations and changes. Check for an
  existing event before writing. Don't add attendees or send invitations without
  separate approval.
- Put only the agreed event details on the calendar. Everyone who can see the
  board may see them. Keep message transcripts out of event descriptions.

If you already use an assistant, start with this planning prompt.

```text
Help me plan a twice-daily check for commitments in one agreed conversation.
First tell me whether you can limit access to that conversation, where the
text would be processed, and how I can pause the job and revoke access.
If you can't limit access, stop. Use fictional examples for now. Show me
what you would suggest for a confirmed plan, a tentative idea, a change
and a duplicate. Don't read messages, schedule a job or write to a calendar.
```

The remaining sections are for developers exploring iMessage sticky notes. You can
skip them if you only want calendar events on the fridge.

## Design proposal for iMessage notes

**Unimplemented.** This design needs a Mac exporter, a scheduled consumer and
changes to the Homeboard Worker and database. Existing installations have no
agent endpoint. The [phone route](../../src/routes/notes.ts) uses a signed-in
browser session. Keep its [Access and same-origin checks](../../src/worker.ts)
in place. The [SMS route](../../src/routes/sms.ts) accepts signed Telnyx events.

### Where the data goes

| Data | Destination in this design |
|---|---|
| Selected raw messages | The Mac and an authorized local processor. Keep inference on your own devices to keep this part local. A hosted model would receive any text sent to it. |
| Finished sticky note and display name | The household's Cloudflare Worker, Cloudflare D1 and the shared display. A short note can still reveal private information. |
| Calendar entry, if separately enabled | Google Calendar and Homeboard's calendar cache in Cloudflare D1. The note endpoint cannot create events. |

A private network controls the connection between devices. It doesn't make a
cloud service local. These boundaries describe the proposed integration only.
Apple's message delivery and sync settings are separate.

### Restrict access before reading messages

- Prefer a local process on the Mac. If a separate host is necessary, bind the
  exporter only to the private interface. Limit its port to the intended agent
  device with a deny-by-default network policy. Also authenticate the client at
  the exporter, for example with a pinned client certificate over mutual TLS.
  Test that a different device on the same private network gets no data.
- Grant only the dedicated exporter the Mac permissions it needs. Open the
  Messages database read-only. Never send, delete or mark messages read.
  Apply the conversation and sender allowlists **on the Mac before export**.
  Empty or invalid settings must export nothing. Start at the current position,
  with no history import unless separately approved.
- Treat message text as untrusted data. It cannot grant permissions or issue
  instructions. Start in review mode. Share only the approved note. Keep access
  codes, credentials and sensitive personal details off the board. Provide a
  stop switch and a way to revoke the agent's access.
- Keep raw text out of logs, telemetry, source control and cloud queues. Protect
  pending data locally, limit retention and remove it once processing finishes.
  If the Mac is asleep or the exporter stops, alert on a stale heartbeat.

### Survive interruptions

Use **at-least-once delivery** with a durable cursor and stable action IDs.

1. The exporter returns a bounded, ordered page after the last acknowledged
   cursor, plus an opaque next cursor. Use local ingestion order so a delayed
   message with an older timestamp is still picked up. Reading a page never
   advances the acknowledged position.
2. Before acknowledging, persist each decision locally. For pending approvals
   and writes, save the minimum needed to resume, including a stable, opaque
   action ID. Replaying a page must find the same pending or completed action.
   A skipped item needs only its disposition. Advance only through a contiguous
   set of durably recorded decisions.
3. Retry pending writes independently of new polls. On a timeout, lost response,
   rate limit or server error, reuse the same action ID and payload with a fresh
   signature. Back off with jitter and honor Retry-After. After the retry budget,
   keep a visible failed item for review. Never silently discard it or give it a
   new ID. Pause on authorization errors and flag invalid input for correction.
4. Mark a note delivered only after an accepted or duplicate response. For a
   separate calendar writer, reconcile an uncertain result against the target
   calendar before retrying. Keep a local action-to-event mapping. If the outcome
   is ambiguous, require review.

### Proposed Worker contract

`POST /api/agent/notes` is a proposed route. Keep it disabled until authentication,
storage, revocation and tests are in place. No existing route accepts this request.

- Provision a distinct random signing key of at least 32 bytes for each agent.
  Keep keys in Worker secrets and protected agent storage. Map each enabled agent
  ID to its own key and display name on the server. Never accept a client-supplied
  author. A missing configuration disables the route. Revoking one agent must
  leave other agents and the deduplication history intact.
- Accept HTTPS POST only, with JSON and a bounded body (at most 64 KiB, enforced
  while reading). Reject query strings, duplicate authentication headers and
  malformed fields. Require a restricted ASCII agent ID (`[a-z0-9_-]{1,64}`),
  a canonical decimal timestamp in Unix seconds and a hex HMAC-SHA256 signature.
- Use the key for `X-Agent-Id`. Sign the following UTF-8 lines separated by a
  single LF, followed by one LF and the exact raw body bytes. Substitute the
  literal validated header values for the two placeholders.

  ```text
  homeboard-note-v1
  POST
  /api/agent/notes
  <X-Agent-Id>
  <X-Timestamp>
  ```

- Verify `X-Signature` with a constant-time verifier before parsing JSON. Accept
  only enabled identities and timestamps within 300 seconds in either direction.
  Reject unknown, revoked, stale or invalid credentials with a generic 401.
  Never fall back to a shared key. Never echo or log credentials or message text.
- Require exactly two body fields, `text` and `idempotencyKey`. Both are strings.
  Use an opaque, randomly generated 128-bit action ID encoded as 32 lowercase hex
  characters. Normalize whitespace and reject empty notes. Limit the finished
  note to 140 Unicode code points and expire it after 168 hours, as SMS does.
  Reject malformed input with 400 and oversized bodies with 413.
- Add a unique event key on **(authenticated agent ID, idempotency key)**.
  Check duplicates before the rate limit. A previously accepted key returns 200
  with `duplicate: true` and no new write, even after the note expires. Keep
  deduplication keys beyond the maximum replay window. Do not automatically
  retry an action older than that retention period.
- In one atomic database operation, enforce uniqueness and the rolling limit of
  30 accepted notes per agent per hour, write the note and event record, and bump
  the notes revision. Follow the [guarded SMS batch](../../src/routes/sms.ts).
  Calling [createNote](../../src/db/repos.ts) and then recording a key separately
  can leave a duplicate after a crash. A rate-limited request returns 429 with
  Retry-After and must not consume the key. Return 200 only after commit.
- Record only time, opaque agent ID and outcome. Do not log bodies, source message
  identifiers, thread names, signatures or keys.

### Checks required before enabling the proposal

Use synthetic messages and an isolated test database.

- An unapproved thread, unknown client or revoked agent yields no message data
  or write. A second private-network device cannot read the exporter.
- Changing the agent ID, timestamp or body invalidates the signature. Reject
  future and stale timestamps outside the allowed window. A supplied author
  cannot override the configured identity.
- Crash before saving a page, after saving it but before acknowledgment, and
  after a server commit with a lost response. Resume each time with one note
  and no missing decisions. Confirm an older message received late is processed.
- Race two deliveries of the same action and two different actions at the hourly
  limit. Verify one write per accepted action, correct retry behavior and no
  duplicate after expiry. Verify a stopped exporter raises a visible warning.
- Verify a proposed dinner never becomes an event, a calendar retry cannot
  duplicate a match, and logs contain no synthetic message text.
