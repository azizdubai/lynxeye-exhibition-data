-- LYNXEYE EXHIBITION DATA — SQLite schema v2 (Phase 2 mail columns; lib.rs migrates v1 DBs)
PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS events(
 id INTEGER PRIMARY KEY, year INTEGER, month TEXT DEFAULT '', organizer TEXT DEFAULT '',
 venue TEXT DEFAULT '', exhibition_name TEXT NOT NULL, sector TEXT DEFAULT '',
 date_from TEXT DEFAULT '', date_to TEXT DEFAULT '', city TEXT DEFAULT '', country TEXT DEFAULT '',
 notes TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'Draft'
   CHECK(status IN ('Draft','Submitted','Approved','Active','Completed','Cancelled')),
 deleted INTEGER NOT NULL DEFAULT 0, deleted_at TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS exhibitors(
 id INTEGER PRIMARY KEY, contact_person TEXT NOT NULL, designation TEXT DEFAULT '',
 company TEXT DEFAULT '', category TEXT DEFAULT '', city TEXT DEFAULT '', country TEXT DEFAULT '',
 phone TEXT DEFAULT '', email TEXT DEFAULT '',
 status TEXT NOT NULL DEFAULT 'Prospect'
   CHECK(status IN ('Prospect','Contacted','Confirmed','Contract Sent','Paid','Cancelled')),
 event_id INTEGER REFERENCES events(id) ON DELETE SET NULL,
 exhibition_name TEXT DEFAULT '', tags TEXT DEFAULT '', notes TEXT DEFAULT '',
 deleted INTEGER NOT NULL DEFAULT 0, deleted_at TEXT, created_at TEXT, updated_at TEXT);
CREATE INDEX IF NOT EXISTS idx_exhibitors_email ON exhibitors(lower(email));
CREATE INDEX IF NOT EXISTS idx_exhibitors_event ON exhibitors(event_id);
CREATE TABLE IF NOT EXISTS mail_log(
 id INTEGER PRIMARY KEY, exhibitor_id INTEGER NOT NULL REFERENCES exhibitors(id) ON DELETE CASCADE,
 direction TEXT NOT NULL CHECK(direction IN ('out','in')),
 kind TEXT NOT NULL CHECK(kind IN ('sent','bounced','replied')),
 at TEXT NOT NULL, subject TEXT DEFAULT '', message_id TEXT DEFAULT '',
 in_reply_to TEXT DEFAULT '', source TEXT DEFAULT '', imap_uid INTEGER, body_preview TEXT DEFAULT '');
CREATE INDEX IF NOT EXISTS idx_mail_exhibitor ON mail_log(exhibitor_id, at);
CREATE TABLE IF NOT EXISTS mail_templates(
 id INTEGER PRIMARY KEY, name TEXT NOT NULL, subject TEXT DEFAULT '', body TEXT DEFAULT '',
 created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS app_state(id INTEGER PRIMARY KEY CHECK(id=1), json TEXT NOT NULL, updated_at TEXT);
