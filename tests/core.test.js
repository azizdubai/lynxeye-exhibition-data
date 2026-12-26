const assert = require("assert");
const C = require("../src/core.js");
let n = 0; const ok = (name, fn) => { fn(); n++; console.log("PASS", name); };

ok("CSV parse with quotes/commas + header alias mapping (Exhibitor Name -> Contact Person)", () => {
  const { headers, records } = C.parseCsv('Exhibitor Name,Company,Email,Exhibition\r\n"Ali, A.","Acme, LLC",ali@example.com,Expo One\r\nSara,Demo Co,sara@example.com,Expo One');
  const m = C.guessMapping(headers);
  assert.strictEqual(m["Exhibitor Name"], "contactPerson");
  assert.strictEqual(C.mapRecord(records[0], m).contactPerson, "Ali, A.");
});

ok("CSV import APPENDS: 60 existing + 40 new = 100", () => {
  const s = C.emptyState();
  for (let i = 0; i < 60; i++) s.exhibitors.push({ id: C.uid(s), contactPerson: "P" + i, company: "Co" + i, email: `p${i}@example.com`, deleted: false });
  const rows = Array.from({ length: 40 }, (_, i) => ({ contactPerson: "N" + i, company: "New" + i, email: `n${i}@example.com`, exhibitionName: "Expo One" }));
  const rep = C.importExhibitors(s, rows, {});
  assert.deepStrictEqual([rep.existing, rep.added, rep.total], [60, 40, 100]);
  assert.strictEqual(s.events.length, 1); // exhibition auto-created once, FK linked
  assert.ok(s.exhibitors[60].eventId);
});

ok("Duplicate detection: email, then contact+company; skip/merge/keep choices", () => {
  const s = C.emptyState();
  s.exhibitors.push({ id: C.uid(s), contactPerson: "Ali A", company: "Acme", email: "ali@example.com", phone: "", deleted: false });
  const rows = [
    { contactPerson: "Ali A", company: "Acme", email: "ALI@example.com", phone: "123" }, // dup by email
    { contactPerson: "Ali A", company: "Acme", email: "other@example.com" },              // dup by name+company
    { contactPerson: "New Person", company: "Fresh", email: "new@example.com" }];          // new
  let rep = C.importExhibitors(s, rows, {}); // default skip dups
  assert.deepStrictEqual([rep.added, rep.skipped, rep.duplicates.length], [1, 2, 2]);
  rep = C.importExhibitors(s, [rows[0]], { 0: "merge" });
  assert.strictEqual(rep.merged, 1); assert.strictEqual(s.exhibitors[0].phone, "123");
  rep = C.importExhibitors(s, [rows[1]], { 0: "keep" });
  assert.strictEqual(rep.added, 1);
});

ok("Mail ticks: sent/bounced/replied counts + follow-up due", () => {
  const s = C.emptyState(); const day = 86400000, now = Date.now();
  const x = { id: C.uid(s), contactPerson: "A", deleted: false }; s.exhibitors.push(x);
  const mail = (kind, dir, daysAgo) => s.mailLog.push({ id: C.uid(s), exhibitorId: x.id, kind, direction: dir, at: new Date(now - daysAgo * day).toISOString() });
  mail("sent", "out", 9);
  let t = C.mailTicks(s, x.id, now);
  assert.deepStrictEqual([t.sent, t.replied, t.followUpDays], [1, false, 9]); // purple due
  mail("replied", "in", 7); // reply = communication 1
  t = C.mailTicks(s, x.id, now);
  assert.deepStrictEqual([t.replied, t.commCount, t.followUpDays], [true, 1, null]);
  mail("sent", "out", 6); // reply back = 2
  assert.strictEqual(C.mailTicks(s, x.id, now).commCount, 2);
  mail("bounced", "in", 1);
  assert.strictEqual(C.mailTicks(s, x.id, now).bounced, 1);
});

ok("Old .exhibitiondb.json migration: Contact Person + FK + stub event", () => {
  const old = { nextId: 9, meta: { name: "Old DB" },
    events: [{ id: 1, year: 2026, organizer: "Org", venue: "DWTC", exhibitionName: "Expo One", sector: "Food", status: undefined, deleted: false }],
    exhibitors: [
      { id: 2, exhibitorName: "Ali A", company: "Acme", email: "ali@example.com", status: "Confirmed", exhibitionName: "Expo One", deleted: false },
      { id: 3, exhibitorName: "Sara B", company: "Demo", email: "sara@example.com", status: "Prospect", exhibitionName: "Unknown Expo", deleted: false }] };
  assert.ok(C.isOldBackup(old));
  const { state, report } = C.migrateOldBackup(old);
  assert.strictEqual(state.exhibitors[0].contactPerson, "Ali A");
  assert.strictEqual(state.exhibitors[0].eventId, state.events[0].id);
  assert.strictEqual(report.createdEvents.length, 1);
  assert.ok(state.exhibitors[1].eventId);
  assert.strictEqual(state.events[0].status, "Active");
});

ok("CSV export guards formula injection + BOM", () => {
  const csv = C.toCsv(["Contact Person"], [["=HYPERLINK(evil)"], ["Normal"]]);
  assert.ok(csv.startsWith("\uFEFF")); assert.ok(csv.includes("'=HYPERLINK"));
});

ok("Template rendering: placeholders, spacing, unknown left visible", () => {
  const x = { contactPerson: "Ali A", company: "Acme", email: "ali@example.com", exhibitionName: "Expo One" };
  assert.strictEqual(C.renderTemplate("Dear {{ContactPerson}} of {{ Company }} — {{Exhibition}}", x),
    "Dear Ali A of Acme — Expo One");
  assert.strictEqual(C.renderTemplate("Hi {{ContactPerson}} {{Booth}}", x), "Hi Ali A {{Booth}}");
  assert.deepStrictEqual(C.unknownPlaceholders("{{Company}} {{Booth}} {{Booth}}"), ["Booth"]);
  assert.strictEqual(C.renderTemplate("{{Exhibition}}", x, { exhibitionName: "Real Event" }), "Real Event");
});

function mailState() {
  const s = C.emptyState();
  const a = { id: C.uid(s), contactPerson: "Ali A", company: "Acme", email: "ali@example.com", status: "Prospect", deleted: false };
  const b = { id: C.uid(s), contactPerson: "Sara B", company: "Demo", email: "sara@example.com", status: "Prospect", deleted: false };
  s.exhibitors.push(a, b);
  s.mailLog.push({ id: C.uid(s), exhibitorId: a.id, kind: "sent", direction: "out",
    at: new Date().toISOString(), subject: "Invitation: Expo One", messageId: "<abc123@lynxeye.ae>" });
  return { s, a, b };
}

ok("Reply matching: In-Reply-To, References, sender+subject fallback, own mail ignored", () => {
  const { s, a } = mailState();
  assert.deepStrictEqual(
    C.matchIncoming(s, { from: "Ali <ali@example.com>", subject: "Re: Invitation: Expo One",
      messageId: "<r1@x>", inReplyTo: "<abc123@lynxeye.ae>" }),
    { kind: "replied", exhibitorId: a.id, via: "in-reply-to" });
  assert.strictEqual(C.matchIncoming(s, { from: "ali@example.com", subject: "anything",
    references: "<old@x> <abc123@lynxeye.ae>" }).via, "in-reply-to");
  assert.strictEqual(C.matchIncoming(s, { from: "ali@example.com",
    subject: "RE: Re: Invitation: Expo One" }).via, "sender+subject");
  assert.strictEqual(C.matchIncoming(s, { from: "Projects@Lynxeye.ae",
    subject: "Invitation: Expo One", inReplyTo: "<abc123@lynxeye.ae>" }), null);
  assert.strictEqual(C.matchIncoming(s, { from: "stranger@example.com", subject: "Hello" }), null);
});

ok("Bounce matching: DSN Final-Recipient, X-Failed-Recipients, original Message-ID", () => {
  const { s, a, b } = mailState();
  const dsn = { from: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>",
    subject: "Delivery Status Notification (Failure)", messageId: "<dsn1@google>",
    contentType: "multipart/report; report-type=delivery-status",
    body: "Final-Recipient: rfc822; sara@example.com\nStatus: 5.1.1\nDiagnostic-Code: smtp; 550 no such user" };
  assert.deepStrictEqual(C.matchIncoming(s, dsn), { kind: "bounced", exhibitorId: b.id, via: "dsn-recipient" });
  assert.strictEqual(C.matchIncoming(s, { from: "postmaster@x.example", subject: "Undeliverable",
    headers: "X-Failed-Recipients: ali@example.com" }).exhibitorId, a.id);
  assert.strictEqual(C.matchIncoming(s, { from: "mailer-daemon@x.example", subject: "Returned mail",
    body: "Original message: <abc123@lynxeye.ae>" }).via, "dsn-message-id");
  /* Duplicate sync: same incoming Message-ID already recorded -> ignored. */
  s.mailLog.push({ id: C.uid(s), exhibitorId: b.id, kind: "bounced", direction: "in",
    at: new Date().toISOString(), messageId: "<dsn1@google>" });
  assert.strictEqual(C.matchIncoming(s, dsn), null);
});

ok("Bulk selection: filters, no/bad/duplicate emails skipped and reported", () => {
  const s = C.emptyState();
  const mk = (cp, email, status, eventId) => { const x = { id: C.uid(s), contactPerson: cp, company: cp + " Co",
    email, status: status || "Prospect", eventId: eventId || 1, deleted: false }; s.exhibitors.push(x); return x; };
  mk("A", "a@example.com"); mk("B", ""); mk("C", "not-an-email"); mk("D", "A@example.com");
  mk("E", "e@example.com", "Confirmed"); mk("F", "f@example.com", "Prospect", 2);
  let r = C.selectRecipients(s, {});
  assert.deepStrictEqual([r.recipients.length, r.skippedNoEmail.length, r.skippedBadEmail.length,
    r.skippedDuplicateEmail.length], [3, 1, 1, 1]);
  r = C.selectRecipients(s, { status: "Confirmed" });
  assert.deepStrictEqual(r.recipients.map(x => x.contactPerson), ["E"]);
  r = C.selectRecipients(s, { eventId: 2 });
  assert.deepStrictEqual(r.recipients.map(x => x.contactPerson), ["F"]);
  r = C.selectRecipients(s, { selectedIds: [s.exhibitors[0].id] });
  assert.strictEqual(r.recipients.length, 1);
});

ok("Merge mail entries: dedupe by Message-ID, ids assigned, Prospect -> Contacted", () => {
  const { s, a } = mailState();
  const entries = [
    { exhibitorId: a.id, kind: "sent", direction: "out", at: new Date().toISOString(),
      subject: "Again", messageId: "<def456@lynxeye.ae>", source: "smtp" },
    { exhibitorId: a.id, kind: "sent", direction: "out", at: new Date().toISOString(),
      subject: "Again", messageId: "<def456@lynxeye.ae>", source: "smtp" }];
  const r = C.mergeMailEntries(s, entries);
  assert.strictEqual(r.added, 1); assert.ok(r.entries[0].id);
  assert.strictEqual(a.status, "Contacted");
  assert.strictEqual(C.mergeMailEntries(s, entries).added, 0); // re-sync is idempotent
});

ok("Unmatched bounce matches nobody, even with empty-email exhibitors present", () => {
  const s = C.emptyState();
  const noEmail = { id: C.uid(s), contactPerson: "Chevron Middle East, Africa", company: "Chevron Middle East, Africa", email: "", status: "Prospect", deleted: false };
  const withEmail = { id: C.uid(s), contactPerson: "Ali A", company: "Acme", email: "ali@example.com", deleted: false };
  s.exhibitors.push(noEmail, withEmail);
  /* DSN with no extractable recipient and no quoted original Message-ID. */
  assert.strictEqual(C.matchIncoming(s, { from: "mailer-daemon@googlemail.com",
    subject: "Delivery Status Notification (Failure)",
    contentType: "multipart/report; report-type=delivery-status",
    body: "Status: 5.1.1\nDiagnostic-Code: smtp; 550 no such user" }), null);
  /* Reply with empty/unparseable From also matches nobody. */
  assert.strictEqual(C.matchIncoming(s, { from: "", subject: "Re: Hello" }), null);
});

ok("Bounce-only log: replied=false, commCount=0 (no green tick)", () => {
  const s = C.emptyState(); const now = Date.now();
  const x = { id: C.uid(s), contactPerson: "A", email: "a@example.com", deleted: false }; s.exhibitors.push(x);
  s.mailLog.push({ id: C.uid(s), exhibitorId: x.id, kind: "sent", direction: "out", at: new Date(now - 86400000).toISOString() });
  s.mailLog.push({ id: C.uid(s), exhibitorId: x.id, kind: "bounced", direction: "in", at: new Date(now).toISOString() });
  const t = C.mailTicks(s, x.id, now);
  assert.deepStrictEqual([t.sent, t.bounced, t.replied, t.commCount], [1, 1, false, 0]);
});

ok("Cleanup removes sync bounce/reply for no-email + no-sent exhibitor; keeps manual and legitimate", () => {
  const s = C.emptyState(); const at = new Date().toISOString();
  const noEmail = { id: C.uid(s), contactPerson: "No Email", company: "Chevron", email: "", deleted: false };
  const legit = { id: C.uid(s), contactPerson: "Ali", company: "Acme", email: "ali@example.com", deleted: false };
  const sentNoEmail = { id: C.uid(s), contactPerson: "Sent Before", company: "X", email: "", deleted: false };
  s.exhibitors.push(noEmail, legit, sentNoEmail);
  const add = (x, kind, source) => s.mailLog.push({ id: C.uid(s), exhibitorId: x.id, kind,
    direction: kind === "sent" ? "out" : "in", at, source });
  add(noEmail, "bounced", "imap"); add(noEmail, "bounced", "imap"); add(noEmail, "replied", "imap"); // wrong: remove 3
  add(noEmail, "bounced", "manual");        // manual record: keep
  add(legit, "bounced", "imap");            // has email: keep
  add(sentNoEmail, "sent", "smtp"); add(sentNoEmail, "bounced", "imap"); // had sent mail: keep
  assert.strictEqual(C.cleanupBadMailEntries(s), 3);
  assert.strictEqual(s.mailLog.length, 4);
  assert.strictEqual(C.cleanupBadMailEntries(s), 0); // idempotent
  const t = C.mailTicks(s, noEmail.id);
  assert.deepStrictEqual([t.bounced, t.replied, t.commCount], [1, false, 0]); // only manual bounce remains
});

ok("Postmaster Undeliverable + Exim delivery-failed match the right exhibitor", () => {
  const { s, a, b } = mailState();
  /* Exchange/postmaster: recipient in body, not subject. */
  assert.deepStrictEqual(C.matchIncoming(s, { from: "postmaster@partner.example",
    subject: "Undeliverable: Invitation: Expo One", messageId: "<pm1@partner.example>",
    body: "Delivery has failed to these recipients or groups:\n\nsara@example.com\n" +
      "The recipient's mailbox is full.\n\nDiagnostic information for administrators:\n" +
      "Generating server: partner.example\nsara@example.com\nRemote Server returned '550 5.2.2 mailbox full'" }),
    { kind: "bounced", exhibitorId: b.id, via: "dsn-recipient" });
  assert.strictEqual(C.matchIncoming(s, { from: "postmaster@partner.example",
    subject: "Undeliverable: Invitation: Expo One",
    body: "Delivery to the following recipients failed permanently:\n\n    ali@example.com\n\nTechnical details: 550 no such user" }).exhibitorId, a.id);
  /* Exim/cPanel mail-system notice. */
  assert.strictEqual(C.matchIncoming(s, { from: "Mail Delivery System <Mailer-Daemon@host.example>",
    subject: "Mail delivery failed: returning message to sender",
    body: "This message was created automatically by mail delivery software.\n\n" +
      "A message that you sent could not be delivered to one or more of its recipients. " +
      "This is a permanent error. The following address(es) failed:\n\n  sara@example.com\n" +
      "    SMTP error from remote mail server after RCPT TO:<sara@example.com>:\n" +
      "    host mx.example [192.0.2.1]: 550 no such mailbox" }).exhibitorId, b.id);
  /* "<email>: host ... said: 550" form, recipient unknown to patterns above. */
  assert.strictEqual(C.bounceRecipient({ headers: "",
    body: "ali@example.com: host mx.example said: 550 5.1.1 User unknown" }, []), "ali@example.com");
});

ok("Delay notices are NOT bounces; permanent failure still bounces", () => {
  const { s, a, b } = mailState();
  /* Google delay format. */
  const delay = { from: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>",
    subject: "Delivery Status Notification (Delay)", messageId: "<delay1@google>",
    contentType: "multipart/report; report-type=delivery-status",
    body: "Delivery to the following recipient has been delayed:\n\n     ali@example.com\n\n" +
      "Message will be retried for 2 more day(s). We will keep trying.\n" +
      "Final-Recipient: rfc822; ali@example.com\nAction: delayed\nStatus: 4.4.7" };
  assert.strictEqual(C.isDelayNotice(delay), true);
  assert.strictEqual(C.isBounceMessage(delay), false);
  assert.strictEqual(C.matchIncoming(s, delay), null);
  /* DSN Action: delayed + temporary failure, neutral subject. */
  assert.strictEqual(C.matchIncoming(s, { from: "mailer-daemon@x.example",
    subject: "Delivery Status Notification",
    body: "Final-Recipient: rfc822; sara@example.com\nAction: delayed\nStatus: 4.2.0\n" +
      "Diagnostic-Code: smtp; 452 temporary failure, try again later" }), null);
  /* Same recipient, later permanent failure (word 'delayed' in quoted text) -> bounce. */
  assert.deepStrictEqual(C.matchIncoming(s, { from: "mailer-daemon@googlemail.com",
    subject: "Delivery Status Notification (Failure)", messageId: "<fail1@google>",
    contentType: "multipart/report; report-type=delivery-status",
    body: "Delivery to the following recipient failed permanently:\n\n     ali@example.com\n\n" +
      "Technical details: message was delayed, then failed permanently.\n" +
      "Final-Recipient: rfc822; ali@example.com\nAction: failed\nStatus: 5.4.7" }),
    { kind: "bounced", exhibitorId: a.id, via: "dsn-recipient" });
  assert.ok(b.id); // (b unused beyond state setup)
});


ok("sortEvents: exhibitions A-Z case-insensitive, input not mutated", () => {
  const evs = [{ id: 3, exhibitionName: "gulfood 2027" }, { id: 1, exhibitionName: "ADIPEC 2026" },
    { id: 2, exhibitionName: "Big 5 Global" }, { id: 4, exhibitionName: "adipec 2027" }];
  assert.deepStrictEqual(C.sortEvents(evs).map(e => e.id), [1, 4, 2, 3]);
  assert.deepStrictEqual(evs.map(e => e.id), [3, 1, 2, 4]);
});

console.log(`\nAll ${n} tests passed.`);
