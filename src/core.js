/* LYNXEYE EXHIBITION DATA — pure core logic (browser + Node tests). */
(function (global) {
"use strict";
const EXHIBITOR_STATUSES = ["Prospect","Contacted","Confirmed","Contract Sent","Paid","Cancelled"];
const EVENT_STATUSES = ["Draft","Submitted","Approved","Active","Completed","Cancelled"];
const norm = s => String(s == null ? "" : s).trim().toLowerCase().replace(/\s+/g, " ");
const str = s => String(s == null ? "" : s).trim();
const DEFAULT_MAIL_EMAIL="Projects@Lynxeye.ae";
function emptyState(){return {events:[],exhibitors:[],mailLog:[],templates:[],
 settings:{followUpDays:5,mailEmail:DEFAULT_MAIL_EMAIL,autoSyncMail:true,lastMailSyncAt:"",mailRateLimitMs:1500},
 nextId:1,meta:{name:"LYNXEYE EXHIBITION DATA",createdAt:new Date().toISOString()}};}
/* Fill in settings added in later phases without wiping user choices. */
function ensureSettings(state){state.settings=Object.assign(emptyState().settings,state.settings||{});
 state.mailLog=state.mailLog||[];state.templates=state.templates||[];return state;}
/* Remove impossible sync-recorded entries (v1.1.2 fix): IMAP bounce/reply
   assigned to an exhibitor with no email and no sent mail (empty-address
   matching bug). Manual/demo entries are never touched. Idempotent.
   Returns number removed. */
function cleanupBadMailEntries(state){
  state.mailLog=state.mailLog||[];state.exhibitors=state.exhibitors||[];
  const byId={};state.exhibitors.forEach(x=>byId[x.id]=x);
  const hasSent={};state.mailLog.forEach(m=>{if(m.kind==="sent")hasSent[m.exhibitorId]=true;});
  const before=state.mailLog.length;
  state.mailLog=state.mailLog.filter(m=>{
    if(m.source!=="imap")return true;
    if(m.kind!=="bounced"&&m.kind!=="replied")return true;
    const x=byId[m.exhibitorId];
    if(!x)return true;
    if(norm(x.email))return true;
    if(hasSent[m.exhibitorId])return true;
    return false;
  });
  return before-state.mailLog.length;
}
function uid(state){return state.nextId++;}

/* ---------- CSV ---------- */
function parseCsv(text){
  text = String(text||"").replace(/^\uFEFF/,"");
  const rows=[]; let row=[],cell="",q=false;
  for(let i=0;i<text.length;i++){const c=text[i];
    if(q){ if(c==='"'){ if(text[i+1]==='"'){cell+='"';i++;} else q=false; } else cell+=c; }
    else if(c==='"') q=true;
    else if(c===','){row.push(cell);cell="";}
    else if(c==='\n'||c==='\r'){ if(c==='\r'&&text[i+1]==='\n')i++; row.push(cell);cell=""; if(row.some(v=>v.trim()!==""))rows.push(row); row=[]; }
    else cell+=c;
  }
  row.push(cell); if(row.some(v=>v.trim()!==""))rows.push(row);
  if(!rows.length) return {headers:[],records:[]};
  const headers=rows[0].map(h=>h.trim());
  const records=rows.slice(1).map(r=>{const o={};headers.forEach((h,i)=>o[h]=str(r[i]));return o;});
  return {headers,records};
}
function csvCell(v){let s=String(v==null?"":v); if(/^[=+\-@\t\r]/.test(s)) s="'"+s; return /[",\n]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s;}
function toCsv(headers,rows){return "\uFEFF"+[headers.join(",")].concat(rows.map(r=>r.map(csvCell).join(","))).join("\r\n");}

const EXHIBITOR_FIELDS=["contactPerson","designation","company","category","city","country","phone","email","status","exhibitionName","tags","notes"];
const HEADER_ALIASES={contactperson:"contactPerson",exhibitorname:"contactPerson",name:"contactPerson",contact:"contactPerson",
 designation:"designation",title:"designation",jobtitle:"designation",company:"company",organisation:"company",organization:"company",
 category:"category",type:"category",city:"city",country:"country",phone:"phone",mobile:"phone",telephone:"phone",
 email:"email",emailaddress:"email",status:"status",exhibition:"exhibitionName",exhibitionname:"exhibitionName",event:"exhibitionName",
 tags:"tags",notes:"notes",note:"notes"};
function guessMapping(headers){const m={};headers.forEach(h=>{const k=norm(h).replace(/[^a-z]/g,"");if(HEADER_ALIASES[k])m[h]=HEADER_ALIASES[k];});return m;}
function mapRecord(rec,mapping){const o={};Object.keys(mapping).forEach(h=>{if(mapping[h])o[mapping[h]]=str(rec[h]);});return o;}

/* ---------- Duplicates ---------- */
function findDuplicate(state,cand,ignoreId){
  const active=state.exhibitors.filter(x=>!x.deleted&&x.id!==ignoreId);
  if(cand.email){const hit=active.find(x=>norm(x.email)&&norm(x.email)===norm(cand.email)); if(hit)return{match:hit,reason:"Same email"};}
  if(cand.contactPerson&&cand.company){
    const hit=active.find(x=>norm(x.contactPerson)===norm(cand.contactPerson)&&norm(x.company)===norm(cand.company));
    if(hit)return{match:hit,reason:"Same contact person + company"};
  }
  return null;
}
/* rows: mapped exhibitor objects. decisions: {rowIndex:'keep'|'skip'|'merge'} default skip for dups.
   Appends only; never overwrites existing count. Returns report. */
function importExhibitors(state,rows,decisions){
  decisions=decisions||{};
  const report={existing:state.exhibitors.filter(x=>!x.deleted).length,added:0,skipped:0,merged:0,duplicates:[],invalid:0};
  rows.forEach((r,i)=>{
    if(!str(r.contactPerson)&&!str(r.company)&&!str(r.email)){report.invalid++;report.skipped++;return;}
    const dup=findDuplicate(state,r);
    if(dup){
      report.duplicates.push({row:i,reason:dup.reason,existingId:dup.match.id});
      const d=decisions[i]||"skip";
      if(d==="skip"){report.skipped++;return;}
      if(d==="merge"){EXHIBITOR_FIELDS.forEach(f=>{if(!str(dup.match[f])&&str(r[f]))dup.match[f]=str(r[f]);});
        dup.match.updatedAt=new Date().toISOString();report.merged++;return;}
      /* keep: fall through and add as new */
    }
    const ev=ensureEventByName(state,r.exhibitionName);
    state.exhibitors.push(Object.assign({id:uid(state),designation:"",category:"",city:"",country:"",phone:"",email:"",tags:"",notes:"",
      status:EXHIBITOR_STATUSES.includes(r.status)?r.status:"Prospect",deleted:false,
      createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()},pick(r,EXHIBITOR_FIELDS),
      {eventId:ev?ev.id:null,exhibitionName:ev?ev.exhibitionName:str(r.exhibitionName)}));
    report.added++;
  });
  report.total=state.exhibitors.filter(x=>!x.deleted).length;
  return report;
}
function pick(o,keys){const r={};keys.forEach(k=>{if(o[k]!==undefined)r[k]=o[k];});return r;}
function ensureEventByName(state,name){
  name=str(name); if(!name)return null;
  let ev=state.events.find(e=>!e.deleted&&norm(e.exhibitionName)===norm(name));
  if(!ev){ev={id:uid(state),year:new Date().getFullYear(),month:"",organizer:"",venue:"",exhibitionName:name,sector:"",
    dateFrom:"",dateTo:"",city:"",country:"",notes:"Created automatically (exhibitor import / migration). Please complete details.",
    status:"Active",deleted:false,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
    state.events.push(ev);}
  return ev;
}

/* ---------- Mail ticks ---------- */
/* mailLog entries: {exhibitorId, direction:'out'|'in', kind:'sent'|'bounced'|'replied', at:ISO} */
function mailTicks(state,exhibitorId,now){
  now=now?new Date(now):new Date();
  const log=state.mailLog.filter(m=>m.exhibitorId===exhibitorId).slice().sort((a,b)=>new Date(a.at)-new Date(b.at));
  const sent=log.filter(m=>m.kind==="sent").length;
  const bounced=log.filter(m=>m.kind==="bounced").length;
  const firstReply=log.findIndex(m=>m.kind==="replied");
  const replied=firstReply>=0;
  const commCount=replied?log.slice(firstReply).filter(m=>m.kind!=="bounced").length:0;
  let followUpDays=null;
  const lastOut=[...log].reverse().find(m=>m.kind==="sent");
  if(lastOut){
    const after=log.filter(m=>new Date(m.at)>new Date(lastOut.at));
    const answered=after.some(m=>m.direction==="in"||m.kind==="replied");
    const bouncedAfter=after.some(m=>m.kind==="bounced");
    if(!answered&&!bouncedAfter){
      const days=Math.floor((now-new Date(lastOut.at))/86400000);
      const threshold=(state.settings&&state.settings.followUpDays)||5;
      if(days>=threshold)followUpDays=days;
    }
  }
  return {sent,bounced,replied,commCount,followUpDays};
}

/* ---------- Direct mail: templates, recipients, bounce/reply matching ----------
   Pure functions (mirrored in src-tauri/src/mail.rs for IMAP sync). */
const TEMPLATE_PLACEHOLDERS=["ContactPerson","Company","Exhibition","Designation","City","Country","Email","Status"];
function renderTemplate(text,exhibitor,event){
  const values={ContactPerson:exhibitor&&exhibitor.contactPerson,Company:exhibitor&&exhibitor.company,
    Exhibition:(event&&event.exhibitionName)||(exhibitor&&exhibitor.exhibitionName),
    Designation:exhibitor&&exhibitor.designation,City:exhibitor&&exhibitor.city,
    Country:exhibitor&&exhibitor.country,Email:exhibitor&&exhibitor.email,Status:exhibitor&&exhibitor.status};
  /* Unknown {{Placeholders}} are left untouched so typos are visible in preview. */
  return String(text==null?"":text).replace(/\{\{\s*([A-Za-z]+)\s*\}\}/g,(m,k)=>
    Object.prototype.hasOwnProperty.call(values,k)?str(values[k]):m);
}
function unknownPlaceholders(text){
  const found=[];String(text==null?"":text).replace(/\{\{\s*([A-Za-z]+)\s*\}\}/g,(m,k)=>{
    if(!TEMPLATE_PLACEHOLDERS.includes(k)&&!found.includes(k))found.push(k);return m;});
  return found;
}
const EMAIL_RE=/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
function isValidEmail(s){return EMAIL_RE.test(str(s));}
/* Bulk selection: filter exhibitors, keep only mailable ones, report skips.
   opts: {query,status,eventId,selectedIds:Set|Array|null} — selectedIds null = all filtered. */
function selectRecipients(state,opts){
  opts=opts||{};const sel=opts.selectedIds==null?null:new Set([...opts.selectedIds].map(Number));
  const q=norm(opts.query);
  const filtered=state.exhibitors.filter(x=>!x.deleted&&
    (!sel||sel.has(x.id))&&
    (!opts.status||x.status===opts.status)&&
    (!opts.eventId||String(x.eventId)===String(opts.eventId))&&
    (!q||norm([x.contactPerson,x.company,x.email,x.exhibitionName].join(" ")).includes(q)));
  const recipients=[],skippedNoEmail=[],skippedBadEmail=[],seen=new Set(),skippedDuplicateEmail=[];
  filtered.forEach(x=>{
    if(!str(x.email)){skippedNoEmail.push(x);return;}
    if(!isValidEmail(x.email)){skippedBadEmail.push(x);return;}
    const k=norm(x.email);
    if(seen.has(k)){skippedDuplicateEmail.push(x);return;} /* never mail same address twice in one batch */
    seen.add(k);recipients.push(x);
  });
  return {filtered,recipients,skippedNoEmail,skippedBadEmail,skippedDuplicateEmail};
}
/* Exhibitions A-Z (case-insensitive) for dropdowns/lists; copy, no mutation. */
function sortEvents(events){
  return [...(events||[])].sort((a,b)=>
    String(a.exhibitionName||"").localeCompare(String(b.exhibitionName||""),undefined,{sensitivity:"base"})||((a.id||0)-(b.id||0)));
}
function extractEmail(s){const m=String(s||"").match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);return m?m[0].toLowerCase():"";}
function normalizeMessageId(s){return str(s).replace(/^<|>$/g,"").trim().toLowerCase();}
function normalizeSubject(s){
  let t=str(s);
  for(let i=0;i<5;i++){const u=t.replace(/^(re|fwd?|aw|wg)\s*(\[\d+\])?\s*:\s*/i,"");if(u===t)break;t=u;}
  return norm(t);
}
/* Temporary delivery-delay notice (NOT a bounce): mail may still arrive.
   Clear delay markers only, and never when a permanent failure is stated. */
function isDelayNotice(msg){
  const subj=norm(msg.subject),all=(String(msg.headers||"")+"\n"+String(msg.body||"")).toLowerCase();
  if(/failed permanently|permanent failure|action:\s*failed|status:\s*5\./.test(all))return false;
  if(subj.includes("(delay)")||subj.includes("delivery status notification (delay)")||/\bdelayed\b/.test(subj))return true;
  if(/delivery to the following recipients? has been delayed|will keep trying|action:\s*delayed/.test(all))return true;
  if(all.includes("temporary failure")&&/status:\s*4\./.test(all))return true;
  return false;
}
function isBounceMessage(msg){
  if(isDelayNotice(msg))return false; /* delayed != bounced */
  const from=extractEmail(msg.from),subj=norm(msg.subject),ct=norm(msg.contentType);
  if(/^(mailer-daemon|postmaster|mail-daemon)@/.test(from))return true;
  if(ct.includes("multipart/report")&&ct.includes("delivery-status"))return true;
  if(/delivery (status notification|has failed|failure)|undeliverable|mail delivery (failed|subsystem)|returned mail|failure notice/.test(subj))return true;
  const body=String(msg.body||"");
  if(/this message was created automatically by mail delivery software/i.test(body)&&
     /could not be delivered to one or more of its recipients/i.test(body))return true;
  if(/the following address\(es\) failed:|delivery to the following recipients? failed|delivery has failed to these recipients/i.test(body))return true;
  return /Final-Recipient\s*:/i.test(body)&&/(Diagnostic-Code|Status\s*:\s*[45]\.)/i.test(body);
}
/* Recipient whose delivery failed, from DSN headers/body.
   Covers Google DSN, postmaster/Exchange "Undeliverable" and Exim/cPanel
   "Mail delivery failed" formats. Unmatched => "" (matches nobody). */
function bounceRecipient(msg,knownEmails){
  const head=String(msg.headers||"")+"\n"+String(msg.body||"");
  const patterns=[/X-Failed-Recipients\s*:\s*([^\r\n]+)/i,/Final-Recipient\s*:\s*[^;\r\n]*;\s*([^\r\n]+)/i,
    /Original-Recipient\s*:\s*[^;\r\n]*;\s*([^\r\n]+)/i,
    /* Postmaster/Exchange: recipient on the lines after the failure header. */
    /delivery to the following recipients? failed(?: permanently)?:([\s\S]{0,300})/i,
    /delivery has failed to these recipients or groups:([\s\S]{0,300})/i,
    /the following recipient\(s\) cannot be reached:([\s\S]{0,300})/i,
    /your message (?:wasn't|was not|couldn't|could not) be delivered to\s+<?([^\s<>]+@[^\s<>]+)/i,
    /failed permanently:\s*([\s\S]{0,200})/i,
    /* Exim/cPanel: failed addresses listed, then SMTP error detail. */
    /the following address\(es\) failed:([\s\S]{0,300})/i,
    /could not be delivered to one or more of its recipients\.?([\s\S]{0,400})/i,
    /* "<email>: host mx.example said: 550 ..." / recipient rejected forms. */
    /<?([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})>?\s*:\s*host\b[^\r\n]*said:\s*5\d\d/i,
    /<?([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})>?\s*:\s*recipient address rejected/i,
    /recipient address rejected[^\r\n]*?([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/i];
  for(const p of patterns){const m=head.match(p);if(m){const e=extractEmail(m[1]);if(e)return e;}}
  /* Original-message headers quoted after a marker: take their To:. */
  const marker=head.search(/original message|-----original message-----|reporting-mta/i);
  if(marker>=0){const m=head.slice(marker).match(/\bTo:\s*([^\r\n]+)/i);
    if(m){const e=extractEmail(m[1]);if(e)return e;}}
  /* Last resort: a known exhibitor address anywhere in subject/headers/body. */
  if(knownEmails){const lower=(String(msg.subject||"")+"\n"+head).toLowerCase();
    for(const e of knownEmails){if(e&&lower.includes(e))return e;}}
  return "";
}
/* Match one incoming message against state. Returns
   {kind:'bounced'|'replied',exhibitorId,via} or null (unmatched / own mail / duplicate).
   msg: {from,subject,messageId,inReplyTo,references,contentType,headers,body} */
function matchIncoming(state,msg){
  const from=extractEmail(msg.from);
  const account=norm(state.settings&&state.settings.mailEmail);
  if(from&&account&&from===account)return null; /* our own sent copy */
  const incomingId=normalizeMessageId(msg.messageId);
  if(incomingId&&state.mailLog.some(m=>normalizeMessageId(m.messageId)===incomingId&&m.direction==="in"))
    return null; /* already recorded by an earlier sync */
  const active=state.exhibitors.filter(x=>!x.deleted);
  const byEmail=e=>e?active.find(x=>norm(x.email)===e):undefined;
  const sentLog=state.mailLog.filter(m=>m.kind==="sent"&&m.messageId);
  const sentById=id=>sentLog.find(m=>normalizeMessageId(m.messageId)===normalizeMessageId(id));
  if(isBounceMessage(msg)){
    const rcpt=bounceRecipient(msg,active.map(x=>norm(x.email)).filter(Boolean));
    const hit=rcpt&&byEmail(rcpt);
    if(hit)return {kind:"bounced",exhibitorId:hit.id,via:"dsn-recipient"};
    /* DSN often quotes the original Message-ID in the body. */
    const ids=String(msg.body||"").match(/<[^<>\s]+@[^<>\s]+>/g)||[];
    for(const id of ids){const s=sentById(id);if(s)return {kind:"bounced",exhibitorId:s.exhibitorId,via:"dsn-message-id"};}
    return null;
  }
  const refs=[msg.inReplyTo].concat(String(msg.references||"").split(/\s+/)).filter(Boolean);
  for(const r of refs){const s=sentById(r);if(s)return {kind:"replied",exhibitorId:s.exhibitorId,via:"in-reply-to"};}
  /* Fallback: same sender + same subject (ignoring Re:/Fwd:) as a mail we sent them. */
  const sender=from&&byEmail(from);
  if(sender){
    const subj=normalizeSubject(msg.subject);
    if(subj&&sentLog.some(m=>m.exhibitorId===sender.id&&normalizeSubject(m.subject)===subj))
      return {kind:"replied",exhibitorId:sender.id,via:"sender+subject"};
  }
  return null;
}
/* Merge mail entries returned by backend/demo into state, deduping by
   messageId+kind (or id). Assigns ids. Returns {added,entries}. */
function mergeMailEntries(state,entries){
  ensureSettings(state);let added=0;const out=[];
  (entries||[]).forEach(e=>{
    const mid=normalizeMessageId(e.messageId);
    const dup=state.mailLog.some(m=>(e.id&&m.id===e.id)||
      (mid&&normalizeMessageId(m.messageId)===mid&&m.kind===e.kind&&m.exhibitorId===e.exhibitorId));
    if(dup)return;
    const entry=Object.assign({},e,{id:e.id||uid(state)});
    if(entry.id>=state.nextId)state.nextId=entry.id+1;
    state.mailLog.push(entry);out.push(entry);added++;
    if(entry.kind==="sent"){const x=state.exhibitors.find(v=>v.id===entry.exhibitorId);
      if(x&&x.status==="Prospect")x.status="Contacted";}
  });
  return {added,entries:out};
}

/* ---------- Migration from old .exhibitiondb.json ---------- */
function migrateOldBackup(old){
  if(!old||!Array.isArray(old.events)||!Array.isArray(old.exhibitors))
    throw new Error("Not a valid Exhibition Database backup (events/exhibitors missing).");
  const state=emptyState(); const report={events:0,exhibitors:0,createdEvents:[],unmatched:0,trashed:0};
  const idMap={};
  old.events.forEach(e=>{
    const ev={id:uid(state),year:Number(e.year)||new Date().getFullYear(),month:str(e.month),organizer:str(e.organizer),
      venue:str(e.venue),exhibitionName:str(e.exhibitionName)||"(Untitled exhibition)",sector:str(e.sector),
      dateFrom:str(e.dateFrom),dateTo:str(e.dateTo),city:str(e.city),country:str(e.country),notes:str(e.notes),
      status:EVENT_STATUSES.includes(e.status)?e.status:"Active",
      deleted:!!e.deleted,deletedAt:e.deletedAt||null,createdAt:e.createdAt||new Date().toISOString(),updatedAt:e.updatedAt||new Date().toISOString()};
    idMap[e.id]=ev.id; state.events.push(ev); report.events++; if(ev.deleted)report.trashed++;
  });
  old.exhibitors.forEach(x=>{
    let ev=state.events.find(e=>norm(e.exhibitionName)===norm(x.exhibitionName));
    if(!ev&&str(x.exhibitionName)){ev=ensureEventByName(state,x.exhibitionName);report.createdEvents.push(ev.exhibitionName);report.unmatched++;}
    state.exhibitors.push({id:uid(state),contactPerson:str(x.exhibitorName||x.contactPerson),designation:str(x.designation),
      company:str(x.company),category:str(x.category),city:str(x.city),country:str(x.country),phone:str(x.phone),
      email:str(x.email),status:EXHIBITOR_STATUSES.includes(x.status)?x.status:"Prospect",
      eventId:ev?ev.id:null,exhibitionName:ev?ev.exhibitionName:str(x.exhibitionName),tags:str(x.tags),notes:str(x.notes),
      deleted:!!x.deleted,deletedAt:x.deletedAt||null,createdAt:x.createdAt||new Date().toISOString(),updatedAt:x.updatedAt||new Date().toISOString()});
    report.exhibitors++;
  });
  if(old.meta&&old.meta.name)state.meta.oldName=old.meta.name;
  return {state,report};
}
function isOldBackup(o){return !!(o&&Array.isArray(o.events)&&Array.isArray(o.exhibitors)&&o.exhibitors.some(x=>"exhibitorName" in x||"exhibitionName" in x)&&!o.mailLog);}

const api={EXHIBITOR_STATUSES,EVENT_STATUSES,EXHIBITOR_FIELDS,DEFAULT_MAIL_EMAIL,TEMPLATE_PLACEHOLDERS,
 norm,str,emptyState,ensureSettings,cleanupBadMailEntries,uid,parseCsv,toCsv,guessMapping,mapRecord,
 findDuplicate,importExhibitors,ensureEventByName,mailTicks,migrateOldBackup,isOldBackup,
 sortEvents,renderTemplate,unknownPlaceholders,isValidEmail,selectRecipients,extractEmail,normalizeMessageId,
 normalizeSubject,isDelayNotice,isBounceMessage,bounceRecipient,matchIncoming,mergeMailEntries};
if(typeof module!=="undefined"&&module.exports)module.exports=api;
global.LynxCore=api;
})(typeof window!=="undefined"?window:globalThis);
