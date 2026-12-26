# LYNXEYE EXHIBITION DATA — Phases 1 + 2 (v1.1.0)

Standalone desktop app (Mac + Windows, one codebase) replacing Hashim's
Chrome-wrapped HTML database. Analysis of the old app: `../files/ANALYSIS.md`.

## What's built (Phase 1)
- **Tauri v2 shell + SQLite** (`src-tauri/`): real database file `lynxeye.db`
  in the OS app-data folder (Mac: `~/Library/Application Support/ae.lynxeye.exhibitiondata/`,
  Windows: `%APPDATA%\ae.lynxeye.exhibitiondata\`). Schema in `src-tauri/schema.sql`:
  `events` (with status incl. **Approved**), `exhibitors` (`contact_person`, FK `event_id`),
  `mail_log`, `mail_templates`, `settings`. Frontend state is saved transactionally and
  mirrored into the normalized tables.
- **Frontend** (`src/`, vanilla JS, navy/gold): Dashboard (KPIs incl. follow-ups due,
  needs-attention list, approved projects), Events/Projects CRUD with green
  **✓ SUCCESS / APPROVED** bar, Exhibitors CRUD with **Contact Person**, search/filter/sort,
  **4 tiny tick columns** — 🔵 sent+count, 🟠 bounced+count, 🟢 replied+total communication
  count (reply=1, reply back=2…), 🟣 follow-up due+days waiting (default 5 days, configurable) —
  manual mail recording (Mail ▾), CSV export (BOM + formula-injection guard), dated JSON
  backup/restore.
- **Exhibitor CSV import that APPENDS**: column mapping (old "Exhibitor Name" header
  auto-maps to Contact Person), preview shows "60 existing + 40 in file = 100",
  duplicate detection (email first, then contact+company) with per-row
  **Skip / Merge / Keep both**, plus a duplicate scan of existing data.
- **Migration**: Backup & Import accepts Hashim's old `.exhibitiondb.json` —
  `exhibitorName → contactPerson`, free-text exhibition → proper event FK,
  stub events created (and reported) for unmatched names, trash/timestamps preserved.
- **Preview**: `../files/LYNXEYE-EXHIBITION-DATA-preview.html` — single self-contained
  file, fictional sample data, localStorage-backed. Regenerate: `npm run preview`.
- **Tests**: `npm test` — 11 Node tests (CSV append 60+40=100, duplicates, ticks,
  migration, export safety, template rendering, bounce/reply matching, bulk
  selection, mail-entry merge). All passing.

## Building Mac / Windows binaries (honest notes)
This Linux VM cannot produce Mac/Windows binaries, and no signing certificates exist yet.
Exact steps: `PUSH-TO-GITHUB.md`. Two routes:
1. **GitHub Actions** (`.github/workflows/build.yml`): push this `app/` folder to a GitHub
   repo, run the workflow (or tag `v1.0.0`) → artifacts: macOS universal `.app`/`.dmg`,
   Windows `.exe` (NSIS) / `.msi`. Icons are generated from `src-tauri/icons/icon.png`.
2. **Locally**: on a Mac or Windows PC with Rust + Node: `npm install && npx tauri build`.

Builds are **unsigned**: macOS Gatekeeper needs right-click → Open once; Windows
SmartScreen needs "More info → Run anyway". Fine for Hashim's own machines.
Distribution-grade signing = Apple Developer Program (US$99/yr, notarization) +
Windows code-signing certificate; add as CI secrets when wanted.

## Phase 2 — direct mail (built, v1.1.0)
- **✉ Mail screen**: account settings (email prefilled `Projects@Lynxeye.ae`),
  Google App Password field with show/hide + step-by-step setup instructions
  (2-Step Verification → myaccount.google.com/apppasswords), Test Connection,
  templates CRUD with `{{ContactPerson}} {{Company}} {{Exhibition}}` (+
  Designation/City/Country/Email/Status) placeholders and first-recipient
  preview, compose to selected (Exhibitors checkboxes) or filtered exhibitors
  with per-recipient uncheck, skipped-address report (no/invalid/duplicate
  email), confirm-count dialog with time estimate, **Sync bounces & replies**
  button + optional auto-sync on app open, per-exhibitor mail history
  (Mail ▾: subject, direction, source, preview). Manual mark
  sent/bounced/replied remains as fallback.
- **Rust backend** (`src-tauri/src/mail.rs`, pinned lettre 0.11 / imap 2.4.1 /
  keyring 3): `mail_set_credentials` / `mail_credentials_status` /
  `mail_clear_credentials` (App Password → **OS keychain only**, never DB/logs;
  keyring features `apple-native` + `windows-native` + `sync-secret-service`),
  `mail_test_connection` (SMTP + IMAP login + INBOX check),
  `mail_send` (SMTP `smtp.gmail.com:587` STARTTLS, own Message-IDs, single +
  bulk ≤500 with rate limiting default 1.5 s/mail, per-recipient failures,
  stops on auth error, appends `mail_log` + returns entries),
  `mail_sync` (IMAP `imap.gmail.com:993`, polls INBOX since N days, matches
  bounces via DSN/`Final-Recipient`/`X-Failed-Recipients`/original Message-ID
  → 🟠, replies via `In-Reply-To`/`References` then sender+subject → 🟢 +
  communication count; dedupes by Message-ID so re-sync is idempotent).
  Matching logic is mirrored as pure functions in `src/core.js` and unit-tested.
- **Schema v2**: `mail_log` gains `in_reply_to`, `source`, `imap_uid`,
  `body_preview` (lib.rs migrates Phase 1 databases in place).
- **Preview** (`../files/LYNXEYE-EXHIBITION-DATA-preview.html`): full mail UI in
  clearly-labelled **DEMO mode** — simulated send/sync move the ticks, no real
  mail, password never stored. Regenerate: `npm run preview`.

### Honest limits
- **Rust is uncompiled**: written against the pinned crate APIs, but the Linux
  dev VM has no Rust toolchain, so the first GitHub Actions / local build is
  the real compile check. Expect possibly a small fix or two; send Bisi the
  CI error text if a job goes red.
- Bounce/reply detection is **polling** (on open / Sync button), not instant
  push. Some bounces arrive without a usable recipient/Message-ID and will
  show as unmatched — manual marking covers those.
- Gmail limits apply: ~2,000 recipients/day on Google Workspace (lower
  practical bulk pace); the rate limiter (configurable pause) keeps sending
  polite. App Password requires 2-Step Verification on the account; if the
  Workspace admin disables App Passwords, OAuth would be needed instead.
- Sync scans the most recent 300 INBOX messages from the last 30 days by
  default; very old replies/bounces outside that window won't be matched.

## Remaining / next steps
1. Hashim tries the preview (DEMO mail), confirms look/ticks/templates.
2. Push `app/` to a **private** GitHub repo and run the workflow — exact
   steps in `PUSH-TO-GITHUB.md` — then install on his Mac, migrate the real
   `.exhibitiondb.json` backup (~154 records), verify counts together.
3. Create the Google App Password, Test Connection, send a test mail to
   himself, reply, Sync, verify 🟢 tick. Then real exhibitor mail.
4. Later: print/PDF lists, auto-backup rotation, 1024px icon master,
   signing/notarization if distributing beyond his own machines.
