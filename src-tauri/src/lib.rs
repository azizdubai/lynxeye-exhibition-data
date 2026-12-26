// LYNXEYE EXHIBITION DATA — Tauri v2 backend.
// Phase 1 persistence: whole app state is stored transactionally in SQLite
// (app_state JSON) AND mirrored into normalized tables (events, exhibitors,
// mail_log, mail_templates, settings) so the data is queryable/inspectable
// and Phase 2 mail can work against real tables. DB file lives in the OS
// app-data folder: ~/Library/Application Support/... (Mac), %APPDATA%\... (Windows).
use rusqlite::{params, Connection};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{Manager, State};

mod mail;

pub(crate) struct Db(pub(crate) Mutex<Connection>);

fn open_db(app: &tauri::AppHandle) -> Result<Connection, String> {
    let dir: PathBuf = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let conn = Connection::open(dir.join("lynxeye.db")).map_err(|e| e.to_string())?;
    conn.execute_batch(include_str!("../schema.sql")).map_err(|e| e.to_string())?;
    // Phase 2 migration for databases created by Phase 1: add mail columns.
    let mut stmt = conn.prepare("PRAGMA table_info(mail_log)").map_err(|e| e.to_string())?;
    let cols: Vec<String> = stmt.query_map([], |r| r.get::<_, String>(1))
        .map_err(|e| e.to_string())?.filter_map(|r| r.ok()).collect();
    drop(stmt);
    for (col, decl) in [("in_reply_to", "TEXT DEFAULT ''"), ("source", "TEXT DEFAULT ''"),
                        ("imap_uid", "INTEGER"), ("body_preview", "TEXT DEFAULT ''")] {
        if !cols.iter().any(|c| c == col) {
            conn.execute_batch(&format!("ALTER TABLE mail_log ADD COLUMN {} {}", col, decl))
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(conn)
}

#[tauri::command]
fn load_state(db: State<Db>) -> Result<Value, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let json: Option<String> = conn
        .query_row("SELECT json FROM app_state WHERE id=1", [], |r| r.get(0))
        .ok();
    match json {
        Some(j) => serde_json::from_str(&j).map_err(|e| e.to_string()),
        None => Ok(Value::Null),
    }
}

fn s(v: &Value, k: &str) -> String { v.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string() }
fn i(v: &Value, k: &str) -> i64 { v.get(k).and_then(|x| x.as_i64()).unwrap_or(0) }

#[tauri::command]
fn save_state(db: State<Db>, state: Value) -> Result<(), String> {
    let mut conn = db.0.lock().map_err(|e| e.to_string())?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    tx.execute(
        "INSERT INTO app_state(id,json,updated_at) VALUES(1,?1,datetime('now'))
         ON CONFLICT(id) DO UPDATE SET json=excluded.json, updated_at=excluded.updated_at",
        params![state.to_string()],
    ).map_err(|e| e.to_string())?;
    // Mirror into normalized tables.
    tx.execute_batch("DELETE FROM mail_log; DELETE FROM exhibitors; DELETE FROM events; DELETE FROM mail_templates;")
        .map_err(|e| e.to_string())?;
    if let Some(events) = state.get("events").and_then(|v| v.as_array()) {
        for e in events {
            tx.execute("INSERT INTO events(id,year,month,organizer,venue,exhibition_name,sector,date_from,date_to,city,country,notes,status,deleted,deleted_at,created_at,updated_at)
                        VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)",
                params![i(e,"id"), i(e,"year"), s(e,"month"), s(e,"organizer"), s(e,"venue"), s(e,"exhibitionName"),
                        s(e,"sector"), s(e,"dateFrom"), s(e,"dateTo"), s(e,"city"), s(e,"country"), s(e,"notes"),
                        if s(e,"status").is_empty() { "Draft".into() } else { s(e,"status") },
                        e.get("deleted").and_then(|x| x.as_bool()).unwrap_or(false) as i64,
                        s(e,"deletedAt"), s(e,"createdAt"), s(e,"updatedAt")]).map_err(|e| e.to_string())?;
        }
    }
    if let Some(rows) = state.get("exhibitors").and_then(|v| v.as_array()) {
        for x in rows {
            tx.execute("INSERT INTO exhibitors(id,contact_person,designation,company,category,city,country,phone,email,status,event_id,exhibition_name,tags,notes,deleted,deleted_at,created_at,updated_at)
                        VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18)",
                params![i(x,"id"), s(x,"contactPerson"), s(x,"designation"), s(x,"company"), s(x,"category"),
                        s(x,"city"), s(x,"country"), s(x,"phone"), s(x,"email"),
                        if s(x,"status").is_empty() { "Prospect".into() } else { s(x,"status") },
                        x.get("eventId").and_then(|v| v.as_i64()), s(x,"exhibitionName"), s(x,"tags"), s(x,"notes"),
                        x.get("deleted").and_then(|v| v.as_bool()).unwrap_or(false) as i64,
                        s(x,"deletedAt"), s(x,"createdAt"), s(x,"updatedAt")]).map_err(|e| e.to_string())?;
        }
    }
    if let Some(rows) = state.get("mailLog").and_then(|v| v.as_array()) {
        for m in rows {
            tx.execute("INSERT INTO mail_log(id,exhibitor_id,direction,kind,at,subject,message_id,in_reply_to,source,imap_uid,body_preview) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
                params![i(m,"id"), i(m,"exhibitorId"), s(m,"direction"), s(m,"kind"), s(m,"at"), s(m,"subject"), s(m,"messageId"),
                        s(m,"inReplyTo"), s(m,"source"), m.get("imapUid").and_then(|v| v.as_i64()), s(m,"bodyPreview")])
                .map_err(|e| e.to_string())?;
        }
    }
    if let Some(rows) = state.get("templates").and_then(|v| v.as_array()) {
        for t in rows {
            tx.execute("INSERT INTO mail_templates(id,name,subject,body,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6)",
                params![i(t,"id"), s(t,"name"), s(t,"subject"), s(t,"body"), s(t,"createdAt"), s(t,"updatedAt")])
                .map_err(|e| e.to_string())?;
        }
    }
    // Mirror settings (never secrets — the App Password lives in the OS keychain).
    if let Some(settings) = state.get("settings").and_then(|v| v.as_object()) {
        for (k, v) in settings {
            let value = v.as_str().map(|x| x.to_string()).unwrap_or_else(|| v.to_string());
            tx.execute("INSERT INTO settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                params![k, value]).map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let conn = open_db(app.handle())?;
            app.manage(Db(Mutex::new(conn)));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![load_state, save_state,
            mail::mail_set_credentials, mail::mail_credentials_status, mail::mail_clear_credentials,
            mail::mail_test_connection, mail::mail_send, mail::mail_sync])
        .run(tauri::generate_context!())
        .expect("error while running LYNXEYE EXHIBITION DATA");
}
