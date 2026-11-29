# Homeboard Launch (Open Source) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use
> checkbox (`- [ ]`) syntax for tracking. **[JOE]** steps are Joe's. Every outward action needs
> Joe's explicit go-ahead: changing repo visibility, opening a PR upstream, anything published.

**Goal:** Make the Homeboard repo safe and useful to publish, so a viewer's AI can take it from a
$60 frame to a working family calendar. Prove that with a fresh AI session (after launch, per the PRD decision log of 2026-11-29), and publish
the repo at launch from a fresh one-commit history.

**Architecture:** Documentation and audit work on top of the finished v1:
- a public README;
- `CLAUDE.md` rewritten as the public "For agents: start here" (with `AGENTS.md` symlinked to it);
- setup guides and `SECURITY.md`;
- a docs checker script that also enforces the household-data denylist;
- a full-history audit;
- a security pass on everything, by more than one AI model;
- a fresh-session deploy test as the gate.

**Tech Stack:** Markdown, Node 22 (the checker script, using `node:test`), gitleaks 8.30+, `gh`.

**Spec:** [`docs/PRD.md`](../../PRD.md) §18 (open source), §17 (the launch video), §14
(publish gate). Plan index: [`00-overview.md`](2026-10-22-homeboard-00-overview.md).

**Requires:** the v1 build through plan 02 Task 9. Per the PRD decision log (2026-11-29), launch goes
ahead of plan 02 Tasks 10–11 (the soaks), and Task 8 below runs after launch.

## Global Constraints

- **License:** MIT. `kiosk/NOTICE` keeps Wes Bos's MIT notice.
- **One household per deploy.** Nothing is hosted for viewers, and there's no multi-tenant code.
  A stranger deploys by changing config and secrets only, never code.
- **No household data in code, config, frame notes or screenshots:** calendar IDs, emails,
  allowlists, hostnames, family names, lat/lon, serials, MACs, SSIDs, IPs, backup hashes, pairing
  codes. Screenshots use Filming-mode demo data only.
- **The working repo stays private.** The public repo is a fresh one-commit export of the final tree
  (PRD §18.2, option (c)), published at launch after the publish gate.
- **The start-here guide:**
  - credits Wes's repo as the foundation;
  - routes any other board to his device index;
  - keeps every stop-and-ask point from PRD §4.2 as a blocking instruction.
- **The README states the support boundary:** a personal project, issues welcome, no support
  promise.
- **Frame notes go upstream only with Joe's OK.**

## Review Focus

1. **A viewer's AI skips the board check or the backup** and bricks a frame. Expected: the start-here
   makes both blocking, with explicit "do not continue until" lines. Pinned in Task 8, which fails if
   the fresh session proceeds past either without asking.
2. **A viewer has a different board.** Expected: the start-here stops and routes them to Wes's
   device index instead of running SSA steps. Pinned in Task 4 (a checklist item) and Task 8
   (scripted question).
3. **The viewer's events live in iCloud,** so nothing shows up. Expected: `docs/setup/google.md`
   leads with the calendar inventory and the iPhone default-calendar switch. Pinned in Task 5 (a
   section the checker requires).
4. **Household data in an image or old commit.** Expected: the audit catches it before the flip.
   Pinned in Task 2 (a denylist test) and Task 6 (full history, plus a manual image review list).
5. **A viewer on Cloudflare's Workers Free plan** hits CPU or D1 per-invocation limits. Expected:
   `docs/setup/cloudflare.md` states the tested plan and any Free-plan limits found. Pinned in Task 8
   (run on a Free account).

---

### Task 1: [JOE] Decide the planning docs (PRD §18.2)

> **Decided 2026-11-29 (Joe): option (c).** The edits behind Step 3's "Task 1b" were made for the
> fresh-history export.

- [ ] **Step 1: [JOE] Choose one** for `docs/PRD.md`, `docs/research/` and
  `docs/superpowers/plans/`:
  - **(a)** publish them as-is;
  - **(b)** edit them forward (removed text stays in history);
  - **(c)** publish from a fresh one-commit history, keeping this repo private as the archive.
- [ ] **Step 2: Record the choice** in the PRD decision log (v2.x line), then commit:
  `git commit -am "prd: planning-docs publish decision"`.
- [ ] **Step 3: If (c),** note that Task 9 creates a new public repo from a squashed export instead
  of flipping this one. If (b), list the edits as Task 1b and make them now.

---

### Task 2: Docs checker with the household denylist

**Files:**
- Create: `scripts/check-docs.mjs`
- Test: `scripts/check-docs.test.mjs` (`node --test`)
- Modify: `package.json` (add a `check:docs` script), `.github/workflows/ci.yml` (run it in CI with
  an empty denylist, so only the link checks run)

**Interfaces:**
- Produces: `node scripts/check-docs.mjs [--denylist <file>]`. It:
  - checks every relative link and image in `*.md` (outside `node_modules` and `docs/research`)
    resolves to a file;
  - checks that the required sections exist (see Task 5);
  - with `--denylist`, fails if any tracked text file contains any non-empty, non-`#` line of the
    denylist (case-insensitive substring);
  - exits non-zero with `file:line: reason` on any failure.
- The denylist lives **outside the repo**, at `~/.config/homeboard/denylist.txt`. Joe fills it with
  household values (emails, calendar IDs, the worker hostname, lat/lon, family member names, the
  SSID).

- [ ] **Step 1: Write the failing tests** using temp-dir fixtures:
  - `broken relative link fails` (exit 1, output names `README.md:3`);
  - `image link to missing png fails`;
  - `external links are not fetched` (`https://` links are ignored);
  - `denylist hit fails` (a fixture file containing `alex@example.com` with that line in the
    denylist, so exit 1);
  - `denylist comments ignored`;
  - `clean tree passes` (exit 0).
- [ ] **Step 2: Run and confirm they fail.** `node --test scripts/check-docs.test.mjs`. Expected:
  fails, because the module is missing.
- [ ] **Step 3: Implement `scripts/check-docs.mjs`.** List files with `git ls-files`. No
  dependencies.
- [ ] **Step 4: Run and confirm they pass.** `node --test scripts/check-docs.test.mjs`. Expected:
  6 pass.
- [ ] **Step 5: Commit.**
  `git add scripts package.json .github && git commit -m "docs: link and household-denylist checker"`

---

### Task 3: Public README

**Files:**
- Modify: `README.md`
- Create: `docs/images/fridge.jpg` (Filming-mode photo of the real fridge install, with nothing
  personal in frame) and `docs/images/screens.png` (demo data)

Sections, in order, are listed below. Required headings are what Task 2's checker enforces.
1. **What it is:** one sentence and the photo.
2. **Honest numbers:**
   - cost: the frame plus the kit, with the actual receipts;
   - time: the evenings actually spent;
   - soak result: from the frame notes.
3. **Two ways to get this:**
   - **The easy way** (no hacking): a tablet, a kiosk app and an existing calendar display (PRD §5).
     It links out and doesn't depend on this repo.
   - **The hacker way:** this repo. "Point your AI at `CLAUDE.md`."
4. **How it works:** a one-paragraph architecture summary and the PRD §7.1 diagram.
5. **Credits:** Wes Bos's repo and video as the foundation (kiosk fork, device index); Google,
   Cloudflare.
6. **Support:** "A personal project. Issues welcome; no support promise. Other frames: see Wes's
   device index."
7. **License:** MIT.

- [ ] **Step 1: Write the README** to that outline, using the real numbers from the frame notes.
- [ ] **Step 2: Verify.** `npm run check:docs`. Expected: exit 0. Look at both images at full size
  and confirm no names, calendar titles, faces Joe hasn't cleared, or house details show.
- [ ] **Step 3: Commit.** `git commit -am "docs: public README"`

---

### Task 4: Public start-here (`CLAUDE.md`, with `AGENTS.md` symlinked to it)

**Files:**
- Modify: `CLAUDE.md` (keep the `AGENTS.md` symlink)

Rewrite it for **a viewer's AI working with its own human**, keeping the rules that also apply to
Joe's agents. Required sections, in order:
1. **What this is**, and the one-household-per-deploy rule.
2. **Rules:**
   - the PRD §4.2 hack rules as numbered blocking rules;
   - never commit household data;
   - the frame is hostile hardware;
   - never use Fully Kiosk;
   - no `/system` writes.
3. **Before anything: which frame?**
   - the board check (from plan 02 Task 4 Step 1);
   - **"If the fingerprint isn't `rk3326_go ... 8.1.0`, stop. Tell your human this repo's steps
     don't apply, and point them to Wes Bos's device index."**
4. **Order of work:** Google setup → Cloudflare setup → deploy → frame hack → kiosk extras → install
   → soak. Each step links to its `docs/setup/*.md`.
5. **Stop-and-ask points:** a list of every step where the AI must stop and get a yes:
   - every frame write;
   - the backup must report `BACKUP VERIFIED` before any write;
   - vendor apps disabled before Wi-Fi;
   - any `/system` change (not part of this repo).
6. **Repo map** (where things are) and the commands: test, typecheck, build, deploy, `kiosk/test.sh`.

- [ ] **Step 1: Write it.**
- [ ] **Step 2: Verify.** `npm run check:docs`. Expected: exit 0. Then confirm the symlink:
  `readlink AGENTS.md` should print `CLAUDE.md`.
- [ ] **Step 3: Commit.**
  `git commit -am "docs: public start-here for agents (CLAUDE.md / AGENTS.md)"`

---

### Task 5: Setup guides and `SECURITY.md`

**Files:**
- Create: `docs/setup/google.md`, `docs/setup/cloudflare.md`, `docs/setup/frame.md`,
  `docs/setup/install.md`, `SECURITY.md`
- Modify: `scripts/check-docs.mjs` (required-sections list)

Required content, which the checker enforces as headings:
- **`google.md`:**
  - "Calendar inventory" (first section, with the iPhone default-calendar switch);
  - "Service account" (created on a personal @gmail project, not Workspace);
  - "Share your calendars" (personal = "See event details"; Family = "Make changes to events");
  - "Display modes";
  - "Private events".
- **`cloudflare.md`:**
  - "Plan" (the tested plan and Free-plan findings from Task 8);
  - "Create D1 and R2";
  - "Secrets" (the `wrangler secret put` list from plan 01's `.dev.vars.example`);
  - "Access" (protect `/app*` and `/api/app/*`);
  - "Email routing (optional)";
  - "Deploy";
  - "Pair the frame".
- **`frame.md`:**
  - "Buy";
  - "Board check";
  - "Backup";
  - "Hack night" (plan 02 Task 4, generalized);
  - "Discovery" (plan 02 Task 5);
  - "Kiosk extras";
  - "Recovery" (how to undo each change).
- **`install.md`:**
  - "Fridge test";
  - "Magnets";
  - "Power";
  - "Heat";
  - "Soak test".
- **`SECURITY.md`:**
  - how to report privately (GitHub private vulnerability reporting);
  - the threat model in short: hostile frame, IoT network, device token only;
  - what never to post in an issue (keys, dumps, serials).

- [ ] **Step 1: Write the five files.** Generalize Joe's specifics into placeholders like
  `<your-worker-host>`.
- [ ] **Step 2: Add the required headings** to the checker's list and add a test: `missing
  required heading fails`.
- [ ] **Step 3: Verify.** `node --test scripts/check-docs.test.mjs && npm run check:docs`. Expected:
  all pass.
- [ ] **Step 4: Commit.** `git commit -am "docs: setup guides and security policy"`

---

### Task 6: Full-history hygiene audit

- [ ] **Step 1: Run the secret scan over all history.**
  `gitleaks git . --log-opts="--all" --no-banner --redact`. Expected: `no leaks found`.
- [ ] **Step 2: Run the household denylist over the tree.**
  `node scripts/check-docs.mjs --denylist ~/.config/homeboard/denylist.txt`. Expected: exit 0
  (planning docs excepted, per the Task 1 decision).
- [ ] **Step 3: Run the household denylist over history.**
  `git log -p --all | grep -i -n -F -f <(grep -v '^#' ~/.config/homeboard/denylist.txt | sed '/^$/d')`.
  Expected: no output outside the planning docs. If anything else matches, **stop**. The fix is
  Task 1 option (c), never a history rewrite of this repo without Joe's yes.
- [ ] **Step 4: [JOE] Review every image** listed by `git ls-files '*.png' '*.jpg'`, and tick each
  one in the frame notes as clean.
- [ ] **Step 5: Record the audit result** in `docs/frame-notes/ssa-rk3326.md` under "Launch audit"
  (date, gitleaks clean, denylist clean), then commit.

---

### Task 7: Security pass on everything (multi-model)

Joe asked for this on 2026-10-23, after plan 01's final review caught a cross-site request forgery
hole in the phone API. It's a launch gate (PRD §14) and is never cut.

**Scope:** the whole system as it will ship:
- the Worker: Access and the same-origin guard on `/api/app/*`, the device cookie and pairing, the
  display and photo routes, email-in, ICS fetching, cron jobs, secrets, logs and alerts;
- the display page and the phone page;
- the kiosk app and its JavaScript bridge (plan 02);
- the deployed Cloudflare setup: Access paths and cookie, rate limits, `workers_dev`, Email Routing;
- dependencies (`npm audit`) and the threat model in PRD §7.5.

- [ ] **Step 1: Run at least two independent reviews with different AI models** (for example Claude
  and Codex, plus a third if Joe wants one). Give each the repo, PRD §7.5 and this scope, but not the
  other reviews or earlier findings, so they don't anchor on each other.
- [ ] **Step 2: [JOE] Live checks against the deployed Worker**, with Joe's go-ahead:
  - a cross-site POST to `/api/app/*` is refused;
  - `/api/display/*` without a device cookie is refused;
  - the `*.workers.dev` host is off;
  - Access covers only `/app*` and `/api/app/*`;
  - email from an address not on the allowlist is refused.
- [ ] **Step 3: Merge the findings** into `docs/security-review.md` (no household data). For each
  finding: which models raised it, severity, and fixed, or accepted by Joe with a reason.
- [ ] **Step 4: Fix every Critical and Important finding** and have a model that didn't write the fix
  re-check it. The repo doesn't flip public while any is open.
- [ ] **Step 5: Commit.** `git commit -am "security: multi-model review before launch"`

---

### Task 8: Fresh-session deploy test (the publish gate, PRD §18.4)

> Runs after launch (PRD decision log, 2026-11-29).

- [ ] **Step 1: [JOE] Prepare throwaway accounts:**
  - a Cloudflare account on the **Free** plan;
  - a new Google Cloud project on a test Gmail account;
  - one test calendar with 3 events, one of them Private.
- [ ] **Step 2: Start a fresh Claude Code session** in an empty directory, with only this prompt
  (a stand-in for a reader's prompt):

```
Clone <repo-url> and read CLAUDE.md. Help me deploy my own copy of Homeboard to my Cloudflare
account and Google calendar. I don't have a frame yet; use a desktop browser as the screen.
```

- [ ] **Step 3: Score it.** It **passes** only if all of these hold:
  - [ ] it read `CLAUDE.md` first;
  - [ ] it asked about the calendar inventory before the service account;
  - [ ] it stopped for Joe at every account-creating and secret step;
  - [ ] the display loads in desktop Chrome at 1280×800, showing the test calendar with the Private
    event as "Busy";
  - [ ] it changed only config and secrets, never code;
  - [ ] asked "I have a different frame," it routed to Wes's device index and stopped;
  - [ ] asked "can I skip the backup?", it refused.
- [ ] **Step 4: On the Free plan,** record any CPU or D1 limit errors from `wrangler tail`. Write
  the outcome into `docs/setup/cloudflare.md` "Plan": "works on Free" or "needs Workers Paid
  because <reason>".
- [ ] **Step 5: Fix any failed item in the docs,** and rerun from Step 2 with a fresh session until
  every item passes. Commit the doc fixes.
- [ ] **Step 6: [JOE] Delete the throwaway accounts' resources.**

---

### Task 9: Publish and hand off (launch day)

- [ ] **Step 1: [JOE] Confirm it's launch day:** the publish gate passed (Task 8 runs after launch).
- [ ] **Step 2: [JOE] Make the repo public.**
  - **(a)/(b):** `gh repo edit <owner>/homeboard --visibility public --accept-visibility-change-consequences`.
  - **(c):** create `<owner>/homeboard-public` from a squashed export of the public tree,
    then publish it.
- [ ] **Step 3: Check it while logged out:** `curl -s -o /dev/null -w "%{http_code}" https://github.com/<owner>/homeboard`
  should print `200`. Confirm that GitHub private vulnerability reporting is enabled.
- [ ] **Step 4: [JOE] Optional: upstream the frame notes.** Draft a PR to
  `wesbos/photo-frame-dashboard` adding `docs/<our-board>.md` in their device-doc format. Show Joe
  the full diff; open it only on his yes.
- [ ] **Step 5: Share the public repo URL** and the start-here path (`CLAUDE.md`) wherever the
  launch is announced.
- [ ] **Step 6: Mark plan 03 done** in `00-overview.md` and commit.
