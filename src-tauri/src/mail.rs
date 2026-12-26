// LYNXEYE EXHIBITION DATA — Phase 2 direct mail (Google Workspace).
//
// Send:  SMTP smtp.gmail.com:587 STARTTLS via lettre, from Projects@Lynxeye.ae.
// Sync:  IMAP imap.gmail.com:993 via imap crate; polls INBOX for bounces
//        (DSN / mailer-daemon) and replies (In-Reply-To/References, fallback
//        sender+subject) and appends to mail_log so the ticks update.
// Secret: Google App Password lives ONLY in the OS keychain (keyring crate:
//        macOS Keychain / Windows Credential Manager). Never in DB or logs.
//
// NOTE: written carefully against lettre 0.11 / imap 2.4.1 / keyring 3 APIs
// but NOT compiled in the Linux dev VM (no Rust toolchain there). First
// GitHub Actions / local build is the compile check — see README.
use lettre::message::header::ContentType;
use lettre::message::Mailbox;
use lettre::transport::smtp::authentication::Credentials;
use lettre::{Message, SmtpTransport, Transport};
use rusqlite::params;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

use crate::Db;

const SMTP_HOST: &str = "smtp.gmail.com"; // port 587, STARTTLS (starttls_relay)
const IMAP_HOST: &str = "imap.gmail.com"; // port 993, implicit TLS
const KEYCHAIN_SERVICE: &str = "ae.lynxeye.exhibitiondata.mail";
const MAX_BATCH: usize = 500;

/* ---------------- time helpers (no chrono dependency) ---------------- */
fn unix_secs() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}
/// (year, month, day) from days since epoch — Howard Hinnant's algorithm.
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}
fn iso_from_unix(secs: i64) -> String {
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let (y, m, d) = civil_from_days(days);
    format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.000Z", y, m, d, rem / 3600, (rem % 3600) / 60, rem % 60)
}
fn now_iso() -> String { iso_from_unix(unix_secs()) }
fn imap_since(days_ago: i64) -> String {
    const MON: [&str; 12] = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
    let (y, m, d) = civil_from_days((unix_secs() - days_ago.max(0) * 86_400).div_euclid(86_400));
    format!("{}-{}-{}", d, MON[(m - 1) as usize], y)
}
/// Parse an RFC 2822 date ("Mon, 26 Dec 2026 10:00:00 +0400") to ISO UTC.
fn parse_mail_date(s: &str) -> Option<String> {
    const MON: [&str; 12] = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
    let parts: Vec<&str> = s.split_whitespace().collect();
    let mi = parts.iter().position(|p| MON.contains(p))?;
    if mi == 0 || parts.len() < mi + 3 { return None; }
    let day: i64 = parts[mi - 1].parse().ok()?;
    let month = MON.iter().position(|m| *m == parts[mi])? as i64 + 1;
    let year: i64 = parts[mi + 1].parse().ok()?;
    let time: Vec<i64> = parts[mi + 2].split(':').filter_map(|p| p.parse().ok()).collect();
    if time.len() < 2 { return None; }
    let mut offset: i64 = 0;
    if let Some(tz) = parts.get(mi + 3) {
        if tz.len() == 5 {
            let sign = if tz.starts_with('-') { -1 } else { 1 };
            let hh: i64 = tz[1..3].parse().unwrap_or(0);
            let mm: i64 = tz[3..5].parse().unwrap_or(0);
            offset = sign * (hh * 3600 + mm * 60);
        }
    }
    // days from civil (inverse of civil_from_days)
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = if month > 2 { month - 3 } else { month + 9 };
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    let secs = days * 86_400 + time[0] * 3600 + time.get(1).copied().unwrap_or(0) * 60
        + time.get(2).copied().unwrap_or(0) - offset;
    Some(iso_from_unix(secs))
}

/* ---------------- credentials (OS keychain only) ---------------- */
fn clean_email(email: &str) -> Result<String, String> {
    let e = email.trim().to_string();
    if !e.contains('@') || e.contains(char::is_whitespace) {
        return Err(format!("\"{}\" does not look like an email address.", e));
    }
    Ok(e)
}
fn keychain_entry(email: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYCHAIN_SERVICE, email)
        .map_err(|e| format!("Could not open the OS keychain: {}", e))
}
fn get_app_password(email: &str) -> Result<String, String> {
    keychain_entry(email)?.get_password().map_err(|_| {
        "No Google App Password saved yet. Open Mail → Settings, paste the 16-character \
         App Password for this account, and save it first.".to_string()
    })
}
fn friendly_auth_error(context: &str, raw: &str) -> String {
    let low = raw.to_lowercase();
    if low.contains("535") || low.contains("534") || low.contains("authentication")
        || low.contains("invalid credentials") || low.contains("username and password not accepted")
    {
        format!("{}: Google rejected the sign-in. Use a 16-character Google App Password \
                 (not your normal password) — 2-Step Verification must be ON for the account, \
                 then create the App Password at myaccount.google.com/apppasswords.", context)
    } else if low.contains("timed out") || low.contains("timeout") || low.contains("dns")
        || low.contains("connection") || low.contains("network")
    {
        format!("{}: could not reach Google's mail servers. Check the internet connection and try again. ({})", context, raw)
    } else {
        format!("{}: {}", context, raw)
    }
}

#[tauri::command]
pub async fn mail_set_credentials(email: String, app_password: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let email = clean_email(&email)?;
        // Google shows App Passwords in 4 groups of 4; spaces are not part of it.
        let pw: String = app_password.chars().filter(|c| !c.is_whitespace()).collect();
        if pw.len() < 8 {
            return Err("That App Password looks too short. Google App Passwords are 16 characters.".into());
        }
        keychain_entry(&email)?.set_password(&pw)
            .map_err(|e| format!("Could not save to the OS keychain: {}", e))?;
        Ok(json!({ "email": email, "saved": true }))
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn mail_credentials_status(email: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let email = clean_email(&email)?;
        let has = keychain_entry(&email).and_then(|en| en.get_password().map_err(|e| e.to_string())).is_ok();
        Ok(json!({ "email": email, "hasPassword": has }))
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn mail_clear_credentials(email: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let email = clean_email(&email)?;
        match keychain_entry(&email)?.delete_credential() {
            Ok(()) => Ok(json!({ "email": email, "cleared": true })),
            Err(keyring::Error::NoEntry) => Ok(json!({ "email": email, "cleared": false })),
            Err(e) => Err(format!("Could not remove the saved App Password: {}", e)),
        }
    }).await.map_err(|e| e.to_string())?
}

/* ---------------- SMTP ---------------- */
fn smtp_transport(email: &str, password: &str) -> Result<SmtpTransport, String> {
    let builder = SmtpTransport::starttls_relay(SMTP_HOST)
        .map_err(|e| friendly_auth_error("SMTP setup failed", &e.to_string()))?;
    Ok(builder
        .port(587)
        .credentials(Credentials::new(email.to_string(), password.to_string()))
        .timeout(Some(Duration::from_secs(30)))
        .build())
}

fn imap_session(email: &str, password: &str)
    -> Result<imap::Session<native_tls::TlsStream<std::net::TcpStream>>, String>
{
    let tls = native_tls::TlsConnector::builder().build()
        .map_err(|e| format!("TLS setup failed: {}", e))?;
    let client = imap::connect((IMAP_HOST, 993), IMAP_HOST, &tls)
        .map_err(|e| friendly_auth_error("IMAP connection failed", &e.to_string()))?;
    client.login(email, password)
        .map_err(|(e, _client)| friendly_auth_error("IMAP sign-in failed", &e.to_string()))
}

#[tauri::command]
pub async fn mail_test_connection(email: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let email = clean_email(&email)?;
        let pw = get_app_password(&email)?;
        let transport = smtp_transport(&email, &pw)?;
        match transport.test_connection() {
            Ok(true) => {}
            Ok(false) => return Err("SMTP test failed: Google closed the connection. \
                Check the App Password and that 2-Step Verification is on.".into()),
            Err(e) => return Err(friendly_auth_error("SMTP test failed", &e.to_string())),
        }
        let mut session = imap_session(&email, &pw)?;
        let mailbox = session.select("INBOX")
            .map_err(|e| friendly_auth_error("IMAP INBOX check failed", &e.to_string()))?;
        let exists = mailbox.exists;
        let _ = session.logout();
        Ok(json!({ "email": email, "smtp": true, "imap": true, "inboxMessages": exists }))
    }).await.map_err(|e| e.to_string())?
}

/* ---------------- state / mail_log persistence ----------------
   The frontend owns app state (saved via save_state). Mail commands append
   entries to the stored state JSON + mail_log table under the DB lock, and
   return the entries so the frontend can merge them into its live state. */
fn read_state(app: &AppHandle) -> Value {
    let db = app.state::<Db>();
    let conn = match db.0.lock() { Ok(c) => c, Err(_) => return Value::Null };
    let json: Option<String> = conn
        .query_row("SELECT json FROM app_state WHERE id=1", [], |r| r.get(0)).ok();
    json.and_then(|j| serde_json::from_str(&j).ok()).unwrap_or(Value::Null)
}
/// Append one mail entry; assigns id from state.nextId. Returns entry (with id)
/// or the entry unchanged if no saved state exists yet (frontend still merges).
fn append_mail_entry(app: &AppHandle, mut entry: Value) -> Value {
    let db = app.state::<Db>();
    let conn = match db.0.lock() { Ok(c) => c, Err(_) => return entry };
    let stored: Option<String> = conn
        .query_row("SELECT json FROM app_state WHERE id=1", [], |r| r.get(0)).ok();
    let mut state: Value = match stored.and_then(|j| serde_json::from_str(&j).ok()) {
        Some(s) => s,
        None => return entry,
    };
    let next_id = state.get("nextId").and_then(|v| v.as_i64()).unwrap_or(1);
    entry["id"] = json!(next_id);
    state["nextId"] = json!(next_id + 1);
    if !state.get("mailLog").map(|v| v.is_array()).unwrap_or(false) {
        state["mailLog"] = json!([]);
    }
    // Dedupe against a racing save/sync.
    let mid = norm_msg_id(entry.get("messageId").and_then(|v| v.as_str()).unwrap_or(""));
    let kind = entry.get("kind").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let exhibitor_id = entry.get("exhibitorId").and_then(|v| v.as_i64()).unwrap_or(0);
    let already = !mid.is_empty() && state["mailLog"].as_array().map(|log| log.iter().any(|m| {
        norm_msg_id(m.get("messageId").and_then(|v| v.as_str()).unwrap_or("")) == mid
            && m.get("kind").and_then(|v| v.as_str()) == Some(kind.as_str())
            && m.get("exhibitorId").and_then(|v| v.as_i64()) == Some(exhibitor_id)
    })).unwrap_or(false);
    if already { return entry; }
    state["mailLog"].as_array_mut().unwrap().push(entry.clone());
    if kind == "sent" {
        if let Some(rows) = state.get_mut("exhibitors").and_then(|v| v.as_array_mut()) {
            for x in rows.iter_mut() {
                if x.get("id").and_then(|v| v.as_i64()) == Some(exhibitor_id)
                    && x.get("status").and_then(|v| v.as_str()) == Some("Prospect") {
                    x["status"] = json!("Contacted");
                }
            }
        }
    }
    let _ = conn.execute(
        "INSERT INTO app_state(id,json,updated_at) VALUES(1,?1,datetime('now'))
         ON CONFLICT(id) DO UPDATE SET json=excluded.json, updated_at=excluded.updated_at",
        params![state.to_string()],
    );
    let g = |k: &str| entry.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
    let _ = conn.execute(
        "INSERT OR IGNORE INTO mail_log(id,exhibitor_id,direction,kind,at,subject,message_id,in_reply_to,source,imap_uid,body_preview)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
        params![next_id, exhibitor_id, g("direction"), kind, g("at"), g("subject"), g("messageId"),
                g("inReplyTo"), g("source"), entry.get("imapUid").and_then(|v| v.as_i64()), g("bodyPreview")],
    );
    entry
}

/* ---------------- send (single + bulk, rate limited) ---------------- */
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailRecipient {
    exhibitor_id: i64,
    to: String,
    #[serde(default)] contact_person: String,
    subject: String,
    body: String,
}
static MSG_COUNTER: AtomicU64 = AtomicU64::new(0);
fn new_message_id(email: &str) -> String {
    let domain = email.rsplit('@').next().unwrap_or("lynxeye.ae");
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let n = MSG_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("<lynxeye.{}.{}.{}@{}>", nanos, std::process::id(), n, domain)
}

#[tauri::command]
pub async fn mail_send(app: AppHandle, email: String, recipients: Vec<MailRecipient>,
                       delay_ms: Option<u64>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let email = clean_email(&email)?;
        if recipients.is_empty() { return Err("No recipients selected.".into()); }
        if recipients.len() > MAX_BATCH {
            return Err(format!("Batch too large ({}). Send at most {} at a time — \
                Gmail also limits daily sending (about 2,000/day on Workspace).",
                recipients.len(), MAX_BATCH));
        }
        let pw = get_app_password(&email)?;
        let transport = smtp_transport(&email, &pw)?;
        let from: Mailbox = format!("LYNXEYE Projects <{}>", email).parse()
            .map_err(|e| format!("Sender address problem: {}", e))?;
        let delay = Duration::from_millis(delay_ms.unwrap_or(1500).clamp(500, 10_000));
        let mut entries = Vec::new();
        let mut failures = Vec::new();
        for (idx, r) in recipients.iter().enumerate() {
            if idx > 0 { std::thread::sleep(delay); } // rate limit between sends
            let to: Mailbox = match if r.contact_person.trim().is_empty() {
                r.to.trim().parse()
            } else {
                format!("{} <{}>", r.contact_person.trim(), r.to.trim()).parse()
            } {
                Ok(m) => m,
                Err(e) => { failures.push(json!({"exhibitorId": r.exhibitor_id, "to": r.to,
                    "error": format!("Invalid email address: {}", e)})); continue; }
            };
            let message_id = new_message_id(&email);
            let message = match Message::builder()
                .from(from.clone())
                .reply_to(from.clone())
                .to(to)
                .subject(r.subject.clone())
                .message_id(Some(message_id.clone()))
                .header(ContentType::TEXT_PLAIN)
                .body(r.body.clone())
            {
                Ok(m) => m,
                Err(e) => { failures.push(json!({"exhibitorId": r.exhibitor_id, "to": r.to,
                    "error": format!("Could not build message: {}", e)})); continue; }
            };
            match transport.send(&message) {
                Ok(_) => {
                    let entry = append_mail_entry(&app, json!({
                        "exhibitorId": r.exhibitor_id, "direction": "out", "kind": "sent",
                        "at": now_iso(), "subject": r.subject, "messageId": message_id,
                        "source": "smtp",
                        "bodyPreview": r.body.chars().take(240).collect::<String>(),
                    }));
                    entries.push(entry);
                }
                Err(e) => {
                    let msg = friendly_auth_error("Send failed", &e.to_string());
                    let auth = msg.contains("App Password");
                    failures.push(json!({"exhibitorId": r.exhibitor_id, "to": r.to, "error": msg}));
                    if auth { break; } // every later send would fail the same way
                }
            }
        }
        Ok(json!({ "sent": entries.len(), "failed": failures.len(),
                   "entries": entries, "failures": failures }))
    }).await.map_err(|e| e.to_string())?
}

/* ---------------- matching (mirror of core.js matchIncoming) ---------------- */
fn norm(s: &str) -> String { s.trim().to_lowercase() }
fn norm_msg_id(s: &str) -> String {
    s.trim().trim_start_matches('<').trim_end_matches('>').trim().to_lowercase()
}
fn extract_email(s: &str) -> String {
    for token in s.split(|c: char| c.is_whitespace() || matches!(c, '<' | '>' | '"' | ',' | ';' | '(' | ')')) {
        let t = token.trim().trim_matches(|c| c == '.' || c == ':');
        if t.contains('@') && t.rsplit('@').next().map(|d| d.contains('.')).unwrap_or(false) {
            return t.to_lowercase();
        }
    }
    String::new()
}
fn normalize_subject(s: &str) -> String {
    let mut t = s.trim().to_string();
    for _ in 0..5 {
        let low = t.to_lowercase();
        let mut stripped = None;
        for p in ["re:", "fwd:", "fw:", "aw:", "wg:"] {
            if low.starts_with(p) { stripped = Some(t[p.len()..].trim().to_string()); break; }
        }
        // "Re[2]:" style
        if stripped.is_none() && low.starts_with("re[") {
            if let Some(end) = t.find("]:") { stripped = Some(t[end + 2..].trim().to_string()); }
        }
        match stripped { Some(u) if u != t => t = u, _ => break }
    }
    t.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}
struct Incoming {
    uid: Option<u32>, from: String, subject: String, message_id: String,
    in_reply_to: String, references: String, content_type: String,
    headers: String, body: String, date_iso: String,
}
/// Temporary delivery-delay notice (NOT a bounce) — mirror of core.js.
/// Clear delay markers only, never when a permanent failure is stated.
fn is_delay_notice(m: &Incoming) -> bool {
    let subj = m.subject.to_lowercase();
    let all = format!("{}\n{}", m.headers, m.body).to_lowercase();
    if ["failed permanently", "permanent failure", "action: failed", "action:failed",
        "status: 5.", "status:5."].iter().any(|p| all.contains(p)) { return false; }
    if subj.contains("(delay)") || subj.contains("delivery status notification (delay)")
        || subj.contains("delayed") { return true; }
    if ["delivery to the following recipient has been delayed",
        "delivery to the following recipients has been delayed",
        "will keep trying", "action: delayed", "action:delayed"]
        .iter().any(|p| all.contains(p)) { return true; }
    all.contains("temporary failure") && (all.contains("status: 4.") || all.contains("status:4."))
}
fn is_bounce(m: &Incoming) -> bool {
    if is_delay_notice(m) { return false; } // delayed != bounced
    let from = extract_email(&m.from);
    let subj = m.subject.to_lowercase();
    let ct = m.content_type.to_lowercase();
    if from.starts_with("mailer-daemon@") || from.starts_with("postmaster@")
        || from.starts_with("mail-daemon@") { return true; }
    if ct.contains("multipart/report") && ct.contains("delivery-status") { return true; }
    if ["delivery status notification", "delivery has failed", "delivery failure",
        "undeliverable", "mail delivery failed", "mail delivery subsystem",
        "returned mail", "failure notice"].iter().any(|p| subj.contains(p)) { return true; }
    let body = m.body.to_lowercase();
    if body.contains("this message was created automatically by mail delivery software")
        && body.contains("could not be delivered to one or more of its recipients") { return true; }
    if ["the following address(es) failed:", "delivery to the following recipient failed",
        "delivery to the following recipients failed",
        "delivery has failed to these recipients"].iter().any(|p| body.contains(p)) { return true; }
    body.contains("final-recipient:")
        && (body.contains("diagnostic-code") || body.contains("status: 5.") || body.contains("status: 4."))
}
/// First email in the `window` chars following `marker` in lowercased text.
fn email_after(lower: &str, marker: &str, window: usize) -> String {
    if let Some(pos) = lower.find(marker) {
        let rest: String = lower[pos + marker.len()..].chars().take(window).collect();
        return extract_email(&rest);
    }
    String::new()
}
/// Last email in the `window` chars before `marker` in lowercased text
/// (for "<email>: host ... said: 550" style lines).
fn email_before(lower: &str, marker: &str, window: usize) -> String {
    if let Some(pos) = lower.find(marker) {
        let start = lower[..pos].char_indices().rev().nth(window).map(|(i, _)| i).unwrap_or(0);
        let mut last = String::new();
        for token in lower[start..pos].split(|c: char| c.is_whitespace()
            || matches!(c, '<' | '>' | '"' | ',' | ';' | '(' | ')')) {
            let t = token.trim().trim_matches(|c| c == '.' || c == ':');
            if t.contains('@') && t.rsplit('@').next().map(|d| d.contains('.')).unwrap_or(false) {
                last = t.to_string();
            }
        }
        return last;
    }
    String::new()
}
fn bounce_recipient(m: &Incoming, known: &[String]) -> String {
    let hay = format!("{}\n{}", m.headers, m.body);
    let lower = hay.to_lowercase();
    // Header-style DSN fields, value on the same line.
    for line in hay.lines() {
        let line = line.trim_start();
        let low = line.to_lowercase();
        for key in ["x-failed-recipients:", "final-recipient:", "original-recipient:"] {
            if low.starts_with(key) {
                let e = extract_email(&line[key.len()..]);
                if !e.is_empty() { return e; }
            }
        }
    }
    // Postmaster/Exchange + Exim/cPanel: recipient after the failure header.
    for marker in ["delivery to the following recipients failed permanently:",
        "delivery to the following recipient failed permanently:",
        "delivery to the following recipients failed:",
        "delivery to the following recipient failed:",
        "delivery has failed to these recipients or groups:",
        "the following recipient(s) cannot be reached:",
        "the following address(es) failed:",
        "failed permanently:",
        "could not be delivered to one or more of its recipients"] {
        let e = email_after(&lower, marker, 400);
        if !e.is_empty() { return e; }
    }
    for marker in ["your message wasn't delivered to", "your message was not delivered to",
        "your message couldn't be delivered to", "your message could not be delivered to"] {
        let e = email_after(&lower, marker, 120);
        if !e.is_empty() { return e; }
    }
    // "<email>: host mx.example said: 550" / "<email>: Recipient address rejected".
    for marker in [": host ", ": recipient address rejected"] {
        let e = email_before(&lower, marker, 160);
        if !e.is_empty() { return e; }
    }
    let e = email_after(&lower, "recipient address rejected", 200);
    if !e.is_empty() { return e; }
    // Original-message headers quoted after a marker: take their To:.
    for marker in ["original message", "-----original message-----", "reporting-mta"] {
        if let Some(pos) = lower.find(marker) {
            let rest = &lower[pos..];
            for line in rest.lines() {
                let l = line.trim_start();
                if l.starts_with("to:") {
                    let e = extract_email(&l[3..]);
                    if !e.is_empty() { return e; }
                    break;
                }
            }
        }
    }
    // Last resort: known exhibitor address anywhere in subject/headers/body.
    let all = format!("{}\n{}", m.subject, lower).to_lowercase();
    for e in known { if !e.is_empty() && all.contains(e.as_str()) { return e.clone(); } }
    String::new()
}
/// Returns (kind, exhibitor_id, via) — mirror of core.js matchIncoming.
fn match_incoming(state: &Value, account: &str, m: &Incoming) -> Option<(String, i64, String)> {
    let from = extract_email(&m.from);
    if !from.is_empty() && from == norm(account) { return None; }
    let log: Vec<&Value> = state.get("mailLog").and_then(|v| v.as_array())
        .map(|a| a.iter().collect()).unwrap_or_default();
    let incoming_id = norm_msg_id(&m.message_id);
    if !incoming_id.is_empty() && log.iter().any(|e| {
        e.get("direction").and_then(|v| v.as_str()) == Some("in")
            && norm_msg_id(e.get("messageId").and_then(|v| v.as_str()).unwrap_or("")) == incoming_id
    }) { return None; } // already recorded by an earlier sync
    let exhibitors: Vec<&Value> = state.get("exhibitors").and_then(|v| v.as_array())
        .map(|a| a.iter().filter(|x| x.get("deleted").and_then(|v| v.as_bool()) != Some(true)).collect())
        .unwrap_or_default();
    let by_email = |e: &str| if e.is_empty() { None } else { exhibitors.iter()
        .find(|x| norm(x.get("email").and_then(|v| v.as_str()).unwrap_or("")) == e)
        .and_then(|x| x.get("id").and_then(|v| v.as_i64())) };
    let sent: Vec<&&Value> = log.iter().filter(|e| {
        e.get("kind").and_then(|v| v.as_str()) == Some("sent")
            && !norm_msg_id(e.get("messageId").and_then(|v| v.as_str()).unwrap_or("")).is_empty()
    }).collect();
    let sent_by_id = |id: &str| sent.iter()
        .find(|e| norm_msg_id(e.get("messageId").and_then(|v| v.as_str()).unwrap_or("")) == norm_msg_id(id))
        .and_then(|e| e.get("exhibitorId").and_then(|v| v.as_i64()));
    if is_bounce(m) {
        let known: Vec<String> = exhibitors.iter()
            .map(|x| norm(x.get("email").and_then(|v| v.as_str()).unwrap_or("")))
            .filter(|e| !e.is_empty()).collect();
        let rcpt = bounce_recipient(m, &known);
        if let Some(id) = by_email(&rcpt) {
            return Some(("bounced".into(), id, "dsn-recipient".into()));
        }
        for token in m.body.split(|c: char| c.is_whitespace()) {
            if token.starts_with('<') && token.contains('@') {
                if let Some(id) = sent_by_id(token.trim_matches(|c| matches!(c, '<' | '>' | ',' | ';'))) {
                    return Some(("bounced".into(), id, "dsn-message-id".into()));
                }
            }
        }
        return None;
    }
    let mut refs: Vec<&str> = vec![m.in_reply_to.as_str()];
    refs.extend(m.references.split_whitespace());
    for r in refs {
        if !r.trim().is_empty() {
            if let Some(id) = sent_by_id(r) {
                return Some(("replied".into(), id, "in-reply-to".into()));
            }
        }
    }
    if let Some(id) = by_email(&from) {
        let subj = normalize_subject(&m.subject);
        if !subj.is_empty() && sent.iter().any(|e| {
            e.get("exhibitorId").and_then(|v| v.as_i64()) == Some(id)
                && normalize_subject(e.get("subject").and_then(|v| v.as_str()).unwrap_or("")) == subj
        }) {
            return Some(("replied".into(), id, "sender+subject".into()));
        }
    }
    None
}

/* ---------------- IMAP sync ---------------- */
fn header_value(headers: &str, name: &str) -> String {
    // Unfold continuation lines, then find "Name: value".
    let unfolded = headers.replace("\r\n ", " ").replace("\n ", " ").replace("\r\n\t", " ");
    for line in unfolded.lines() {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case(name) { return v.trim().to_string(); }
        }
    }
    String::new()
}
/// imap 2.4.1 mixes field types: Address mailbox/host and Envelope
/// subject/message_id/in_reply_to/date are Option<&[u8]>, while other
/// fields may be Option<Cow<[u8]>>. Generic over AsRef<[u8]> accepts both
/// (&[u8] and Cow<[u8]> both implement AsRef<[u8]>).
fn cow_str<T: AsRef<[u8]>>(v: &Option<T>) -> String {
    v.as_ref().map(|b| String::from_utf8_lossy(b.as_ref()).to_string()).unwrap_or_default()
}
/// Minimal RFC 2047 encoded-word decoding for subjects (B and Q, UTF-8).
fn decode_mime_words(s: &str) -> String {
    if !s.contains("=?") { return s.to_string(); }
    let mut out = String::new();
    let mut rest = s;
    while let Some(start) = rest.find("=?") {
        out.push_str(&rest[..start]);
        let tail = &rest[start + 2..];
        let parts: Vec<&str> = tail.splitn(4, '?').collect();
        if parts.len() < 4 || !parts[3].starts_with('=') {
            out.push_str("=?"); rest = tail; continue;
        }
        let (encoding, text) = (parts[1].to_uppercase(), parts[2]);
        let after = &parts[3][1..];
        let bytes: Vec<u8> = if encoding == "B" {
            base64_decode(text)
        } else {
            let mut v = Vec::new(); let b = text.as_bytes(); let mut i = 0;
            while i < b.len() {
                match b[i] {
                    b'_' => { v.push(b' '); i += 1; }
                    b'=' if i + 2 < b.len() => {
                        let hex = std::str::from_utf8(&b[i + 1..i + 3]).unwrap_or("");
                        v.push(u8::from_str_radix(hex, 16).unwrap_or(b'?')); i += 3;
                    }
                    c => { v.push(c); i += 1; }
                }
            }
            v
        };
        out.push_str(&String::from_utf8_lossy(&bytes));
        rest = after;
    }
    out.push_str(rest);
    out
}
fn base64_decode(s: &str) -> Vec<u8> {
    fn val(c: u8) -> Option<u32> {
        match c {
            b'A'..=b'Z' => Some((c - b'A') as u32),
            b'a'..=b'z' => Some((c - b'a' + 26) as u32),
            b'0'..=b'9' => Some((c - b'0' + 52) as u32),
            b'+' => Some(62), b'/' => Some(63), _ => None,
        }
    }
    let mut out = Vec::new(); let mut acc: u32 = 0; let mut nbits = 0;
    for &c in s.as_bytes() {
        if c == b'=' { break; }
        if let Some(v) = val(c) {
            acc = (acc << 6) | v; nbits += 6;
            if nbits >= 8 { nbits -= 8; out.push((acc >> nbits) as u8); }
        }
    }
    out
}

#[tauri::command]
pub async fn mail_sync(app: AppHandle, email: String, since_days: Option<i64>,
                       max_messages: Option<usize>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let email = clean_email(&email)?;
        let pw = get_app_password(&email)?;
        let mut session = imap_session(&email, &pw)?;
        session.select("INBOX")
            .map_err(|e| friendly_auth_error("IMAP INBOX open failed", &e.to_string()))?;
        let since = imap_since(since_days.unwrap_or(30).clamp(1, 365));
        let mut uids: Vec<u32> = session.uid_search(format!("SINCE {}", since))
            .map_err(|e| format!("IMAP search failed: {}", e))?
            .into_iter().collect();
        uids.sort_unstable();
        let cap = max_messages.unwrap_or(300).clamp(1, 1000);
        if uids.len() > cap { uids = uids.split_off(uids.len() - cap); }
        let checked = uids.len();
        let mut incoming: Vec<Incoming> = Vec::new();
        if !uids.is_empty() {
            let set = uids.iter().map(|u| u.to_string()).collect::<Vec<_>>().join(",");
            let fetches = session.uid_fetch(&set,
                "(UID ENVELOPE BODY.PEEK[HEADER.FIELDS (REFERENCES CONTENT-TYPE X-FAILED-RECIPIENTS)] BODY.PEEK[TEXT]<0.8192>)")
                .map_err(|e| format!("IMAP fetch failed: {}", e))?;
            for f in fetches.iter() {
                let env = f.envelope();
                let (from, subject, message_id, in_reply_to, date) = match env {
                    Some(e) => {
                        let from = e.from.as_ref().and_then(|addrs| addrs.first()).map(|a| {
                            format!("{}@{}", cow_str(&a.mailbox), cow_str(&a.host))
                        }).unwrap_or_default();
                        (from, decode_mime_words(&cow_str(&e.subject)),
                         cow_str(&e.message_id), cow_str(&e.in_reply_to), cow_str(&e.date))
                    }
                    None => Default::default(),
                };
                let headers = f.header().map(|b| String::from_utf8_lossy(b).to_string()).unwrap_or_default();
                let body = f.text().map(|b| String::from_utf8_lossy(b).to_string()).unwrap_or_default();
                incoming.push(Incoming {
                    uid: f.uid, from, subject, message_id, in_reply_to,
                    references: header_value(&headers, "References"),
                    content_type: header_value(&headers, "Content-Type"),
                    headers, body,
                    date_iso: parse_mail_date(&date).unwrap_or_else(now_iso),
                });
            }
        }
        let _ = session.logout();
        // Match against a fresh snapshot, then append each new entry.
        let state = read_state(&app);
        let (mut bounces, mut replies, mut unmatched) = (0usize, 0usize, 0usize);
        let mut entries = Vec::new();
        for m in &incoming {
            match match_incoming(&state, &email, m) {
                Some((kind, exhibitor_id, via)) => {
                    if kind == "bounced" { bounces += 1; } else { replies += 1; }
                    let entry = append_mail_entry(&app, json!({
                        "exhibitorId": exhibitor_id, "direction": "in", "kind": kind,
                        "at": m.date_iso, "subject": m.subject, "messageId": m.message_id,
                        "inReplyTo": m.in_reply_to, "from": m.from, "source": "imap",
                        "via": via, "imapUid": m.uid,
                        "bodyPreview": m.body.split_whitespace().collect::<Vec<_>>().join(" ")
                            .chars().take(240).collect::<String>(),
                    }));
                    entries.push(entry);
                }
                None => unmatched += 1,
            }
        }
        Ok(json!({ "checked": checked, "bounces": bounces, "replies": replies,
                   "unmatched": unmatched, "entries": entries, "syncedAt": now_iso() }))
    }).await.map_err(|e| e.to_string())?
}
