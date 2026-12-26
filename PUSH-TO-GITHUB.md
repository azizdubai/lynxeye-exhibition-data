# Putting LYNXEYE EXHIBITION DATA on GitHub (to build Mac + Windows apps)

The app code is finished here, but the actual Mac `.app`/`.dmg` and Windows
`.exe` must be built on Mac/Windows machines. GitHub Actions does that for
free: push this `app/` folder to a **private** GitHub repo, run the included
workflow, download the installers. No secrets or passwords are needed for
these unsigned builds.

> ⚠️ **Private repo, always.** The code contains no passwords and no exhibitor
> data, but there is no reason to publish it. Never commit Hashim's database,
> backup files, or the Google App Password — `.gitignore` already blocks
> `*.db`, `*.exhibitiondb.json` and backup JSONs.

## One-time setup (Hashim, ~10 minutes)

1. Create a free account at **github.com** (if not already).
2. Click **+ → New repository**.
   - Name: `lynxeye-exhibition-data`
   - Visibility: **Private** ✅
   - Do **not** add a README/.gitignore/license (this folder already has them).
3. Push this folder. Easiest with GitHub Desktop (desktop.github.com):
   - Install GitHub Desktop, sign in.
   - **File → Add local repository** → choose this `app/` folder.
     If it says "not a git repository", click **create a repository** there.
   - Commit with message `LYNXEYE EXHIBITION DATA v1.1.0`, then
     **Publish repository** → keep **"Keep this code private"** ticked.
   - Alternative (terminal, in this folder):
     ```
     git init && git add -A && git commit -m "LYNXEYE EXHIBITION DATA v1.1.0"
     git branch -M main
     git remote add origin https://github.com/<your-username>/lynxeye-exhibition-data.git
     git push -u origin main
     ```

## Build the installers

4. On github.com open the repo → **Actions** tab → **Build LYNXEYE
   EXHIBITION DATA (Mac + Windows)** → **Run workflow**.
   (Or push a tag like `v1.1.0` — same thing.)
5. Wait for both jobs (macOS + Windows) to go green. First build is the
   slowest (Rust compiles from scratch, roughly 10–25 min); later builds
   use the cache.
   - **If a job goes red:** open it, copy the error text, and send it to
     Bisi. The Rust mail backend was written but not compiled in the dev
     environment, so a small fix or two on first build is possible — that
     is expected, not a disaster.
6. Open the finished run → **Artifacts** at the bottom:
   - `lynxeye-macos-latest` → `.dmg` (and zipped `.app`)
   - `lynxeye-windows-latest` → `.exe` installer (and `.msi`)

## Install (unsigned — one-time warnings are normal)

- **Mac:** open the `.dmg`, drag **LYNXEYE EXHIBITION DATA** to Applications.
  First launch: **right-click the app → Open → Open** (Gatekeeper warns
  because the app is not signed with a paid Apple Developer certificate).
- **Windows:** run the `.exe`. SmartScreen: **More info → Run anyway**.

## First run checklist

1. **Backup & Import → Choose backup file** → select the old
   `.exhibitiondb.json` backup → confirm migration → check counts
   (~154 records) on the Dashboard against the old program.
2. **✉ Mail → Settings:** email is prefilled `Projects@Lynxeye.ae`.
   Create a Google **App Password** (2-Step Verification must be ON;
   myaccount.google.com/apppasswords), paste it, **Save password**,
   **Test connection** — expect "SMTP and IMAP working".
3. Send a test mail to yourself first (select only one exhibitor with your
   own address), check the 🔵 blue tick, reply to it, press
   **↻ Sync bounces & replies**, check the 🟢 green tick + count.
4. Keep using **Backup & Import → Save dated backup** regularly, and keep
   the old program + backup untouched until the new app is proven.

## Later (optional)

- App icon: `src-tauri/icons/icon.png` is 512×512; a 1024×1024 master
  gives crisper icons (CI regenerates all sizes from it).
- Signing/notarization for wider distribution: Apple Developer Program
  (US$99/yr) + Windows code-signing certificate, added as repo secrets.
- Updates: commit changes, run the workflow again (or tag `v1.1.1`).
