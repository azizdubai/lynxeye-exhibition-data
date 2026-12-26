/* LYNXEYE EXHIBITION DATA — frontend. Tauri+SQLite when available, else localStorage (preview). */
(function(){
"use strict";const C=window.LynxCore,esc=s=>String(s==null?"":s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const IS_TAURI=!!(window.__TAURI__&&window.__TAURI__.core);
const LS_KEY="lynxeyeExhibitionDataV1";
let state=C.emptyState(),view="dashboard",query="",statusFilter="",eventFilter="",sortKey="contactPerson",sortDir=1;
let pendingImport=null;
let selectedIds=new Set();           /* exhibitor checkboxes (Exhibitors view) */
let mailQ="",mailStatus="",mailEvent="",mailExcluded=new Set();
let composeTemplateId="",composeSubject="",composeBody="",credStatusText="";

function sampleState(){
  const s=C.emptyState();const now=Date.now(),day=86400000,iso=t=>new Date(t).toISOString();
  const ev=(name,sector,city,country,status,dFrom)=>{const e={id:C.uid(s),year:2027,month:"",organizer:"Sample Organizer",venue:"Sample Venue",
    exhibitionName:name,sector,dateFrom:dFrom,dateTo:"",city,country,notes:"SAMPLE DATA — fictional, for preview only.",status,deleted:false,createdAt:iso(now),updatedAt:iso(now)};s.events.push(e);return e;};
  const e1=ev("Desert Build Expo 2027 (Sample)","Construction","Dubai","UAE","Approved","2027-03-10");
  const e2=ev("Gulf Food Ingredients Fair (Sample)","Food & Beverage","Dubai","UAE","Submitted","2027-02-15");
  const ex=(cp,co,em,st,e)=>{const x={id:C.uid(s),contactPerson:cp,designation:"Sales Manager",company:co,category:"Exhibitor",city:"Dubai",country:"UAE",
    phone:"+971 50 000 0000",email:em,status:st,eventId:e.id,exhibitionName:e.exhibitionName,tags:"sample",notes:"",deleted:false,createdAt:iso(now),updatedAt:iso(now)};s.exhibitors.push(x);return x;};
  const a=ex("Amina Sample","Acme Panels LLC (fictional)","amina@example.com","Contacted",e1);
  const b=ex("Ravi Demo","Demo Foods Trading (fictional)","ravi@example.com","Prospect",e2);
  const c=ex("Sara Example","Example Lighting Co (fictional)","sara@example.com","Confirmed",e1);
  const d=ex("Omar Test","Test Packaging Ltd (fictional)","omar@example.com","Prospect",e2);
  const mail=(x,kind,dir,daysAgo)=>s.mailLog.push({id:C.uid(s),exhibitorId:x.id,kind,direction:dir,at:iso(now-daysAgo*day),subject:"Sample mail"});
  mail(a,"sent","out",9);                       /* follow-up due (purple) */
  mail(b,"sent","out",3);mail(b,"bounced","in",3); /* orange */
  mail(c,"sent","out",12);mail(c,"replied","in",10);mail(c,"sent","out",9);mail(c,"replied","in",8); /* green count 4 */
  mail(d,"sent","out",2);
  s.templates.push({id:C.uid(s),name:"Exhibition invitation (sample)",
    subject:"Invitation: {{Exhibition}} — stand proposal for {{Company}}",
    body:"Dear {{ContactPerson}},\n\nWe would like to invite {{Company}} to exhibit at {{Exhibition}}.\nPlease let us know a convenient time to discuss stand options.\n\nBest regards,\nLYNXEYE Projects\nProjects@Lynxeye.ae",
    createdAt:iso(now),updatedAt:iso(now)});
  return s;
}
async function load(){
  let loaded=false;
  if(IS_TAURI){try{const s=await window.__TAURI__.core.invoke("load_state");if(s&&s.events){state=s;loaded=true;}}catch(e){console.warn(e);}}
  if(!loaded){try{const raw=localStorage.getItem(LS_KEY);if(raw){state=JSON.parse(raw);loaded=true;}}catch(e){}}
  if(!loaded&&window.__LYNX_DEMO__){state=sampleState();}
  C.ensureSettings(state);
  const cleaned=C.cleanupBadMailEntries(state);
  if(cleaned)setTimeout(()=>toast(`Cleaned ${cleaned} wrongly-assigned mail tick(s) from exhibitors with no email.`),600);
  if(!state.templates.length){state.templates.push({id:C.uid(state),name:"Exhibition invitation",
    subject:"Invitation: {{Exhibition}} — stand proposal for {{Company}}",
    body:"Dear {{ContactPerson}},\n\nWe would like to invite {{Company}} to exhibit at {{Exhibition}}.\nPlease let us know a convenient time to discuss stand options.\n\nBest regards,\nLYNXEYE Projects\nProjects@Lynxeye.ae",
    createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});}
  save();
}
const invoke=(cmd,args)=>window.__TAURI__.core.invoke(cmd,args||{});
async function autoSyncMail(){
  if(!IS_TAURI||!state.settings.autoSyncMail)return;
  try{const st=await invoke("mail_credentials_status",{email:state.settings.mailEmail});
    if(!st.hasPassword)return;
    const r=await invoke("mail_sync",{email:state.settings.mailEmail,sinceDays:30,maxMessages:300});
    const merged=C.mergeMailEntries(state,r.entries);
    state.settings.lastMailSyncAt=r.syncedAt;save();render();
    if(merged.added)toast(`Mail sync: ${r.replies} repl${r.replies===1?"y":"ies"}, ${r.bounces} bounce(s) — ticks updated.`);
  }catch(e){console.warn("auto mail sync",e);}
}
async function save(){
  state.meta=state.meta||{};state.meta.updatedAt=new Date().toISOString();
  if(IS_TAURI){try{await window.__TAURI__.core.invoke("save_state",{state});return;}catch(e){console.warn(e);}}
  try{localStorage.setItem(LS_KEY,JSON.stringify(state));}catch(e){toast("Storage full — export a backup now.");}
}
function toast(msg){const t=document.createElement("div");t.className="toast";t.textContent=msg;document.body.appendChild(t);setTimeout(()=>t.remove(),3400);}
function download(name,text,type){const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([text],{type:type||"text/plain"}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);}
const activeEvents=()=>state.events.filter(e=>!e.deleted);
const activeExhibitors=()=>state.exhibitors.filter(x=>!x.deleted);
const eventName=id=>{const e=state.events.find(v=>v.id===id);return e?e.exhibitionName:"";};
const sortedEvents=()=>C.sortEvents(activeEvents());
/* Searchable exhibition combobox: type to filter A-Z list, click/Enter to pick.
   Stores the event id in input.dataset.value (and #<id>Value hidden input if
   present, for forms). Empty value = All exhibitions / none. */
function eventPicker(id,selectedId,emptyLabel){
  const sel=activeEvents().find(e=>String(e.id)===String(selectedId));
  return `<span class="combo"><input id="${id}" class="combo-input" type="text" role="combobox"
    aria-expanded="false" aria-controls="${id}List" aria-autocomplete="list" autocomplete="off"
    placeholder="${esc(emptyLabel)} — type to search…" value="${esc(sel?sel.exhibitionName:"")}"
    data-value="${sel?sel.id:""}" data-empty="${esc(emptyLabel)}">
    <button type="button" class="combo-clear" data-combo-clear="${id}" title="Clear selection" aria-label="Clear exhibition selection">✕</button>
    <span class="combo-list" id="${id}List" role="listbox" hidden></span></span>`;
}
function bindEventPicker(id,onPick){
  const input=document.getElementById(id);if(!input)return;
  const list=document.getElementById(id+"List"),hidden=document.getElementById(id+"Value");
  const emptyLabel=input.dataset.empty||"All exhibitions";
  let items=[],active=-1;
  const selectedName=()=>{const e=activeEvents().find(v=>String(v.id)===String(input.dataset.value));return e?e.exhibitionName:"";};
  function renderList(){
    const q=input.value.trim().toLowerCase();
    const showAll=!q||q===selectedName().toLowerCase();
    const evs=sortedEvents().filter(e=>showAll||e.exhibitionName.toLowerCase().includes(q));
    items=(showAll?[{id:"",name:emptyLabel,detail:""}]:[])
      .concat(evs.map(e=>({id:String(e.id),name:e.exhibitionName,
        detail:[e.year,e.city,e.country].filter(Boolean).join(" · ")})));
    if(active>=items.length)active=items.length-1;
    list.innerHTML=items.map((it,i)=>`<span class="combo-item${i===active?" active":""}" role="option"
      id="${id}Opt${i}" aria-selected="${String(it.id)===String(input.dataset.value)}" data-i="${i}">
      ${esc(it.name)}${it.detail?`<small>${esc(it.detail)}</small>`:""}</span>`).join("")
      ||`<span class="combo-item mut">No exhibition matches “${esc(input.value.trim())}”</span>`;
    list.querySelectorAll(".combo-item[data-i]").forEach(el=>{
      el.onmousedown=ev=>{ev.preventDefault();pick(items[Number(el.dataset.i)]);};});
  }
  function open(){renderList();list.hidden=false;input.setAttribute("aria-expanded","true");}
  function close(restore){list.hidden=true;input.setAttribute("aria-expanded","false");active=-1;
    if(restore)input.value=selectedName();}
  function pick(it){if(!it)return;input.dataset.value=it.id;input.value=it.id?it.name:"";
    if(hidden)hidden.value=it.id;close(false);if(onPick)onPick(it.id);}
  input.onfocus=()=>{input.select();open();};
  input.oninput=()=>{active=-1;open();};
  input.onblur=()=>setTimeout(()=>close(true),150);
  input.onkeydown=ev=>{
    if(ev.key==="ArrowDown"||ev.key==="ArrowUp"){ev.preventDefault();if(list.hidden)open();
      active=Math.min(items.length-1,Math.max(0,active+(ev.key==="ArrowDown"?1:-1)));renderList();
      const el=document.getElementById(id+"Opt"+active);if(el)el.scrollIntoView({block:"nearest"});}
    else if(ev.key==="Enter"){ev.preventDefault();
      if(active>=0&&items[active])pick(items[active]);
      else{const q=input.value.trim().toLowerCase();
        const exact=items.find(it=>it.id&&it.name.toLowerCase()===q);
        if(exact)pick(exact);else if(items.length===1)pick(items[0]);
        else if(!q)pick({id:"",name:emptyLabel});}}
    else if(ev.key==="Escape"){close(true);input.blur();}
  };
  const clear=document.querySelector(`[data-combo-clear="${id}"]`);
  if(clear)clear.onmousedown=ev=>{ev.preventDefault();pick({id:"",name:emptyLabel});input.focus();};
}

function ticksHtml(x){
  const t=C.mailTicks(state,x.id);
  const cell=(on,cls,sym,count,title)=>`<td class="tick ${on?cls:"off"}" title="${title}">${sym}${on&&count!=null?`<small>${count}</small>`:""}</td>`;
  return cell(t.sent>0,"blue","✓",t.sent,"Mail sent")
       + cell(t.bounced>0,"orange","✓",t.bounced,"Bounced / rejected")
       + cell(t.replied,"green","✓",t.commCount,"Replied — total communications")
       + cell(t.followUpDays!=null,"purple","◷",t.followUpDays,"Follow-up due — days waiting");
}
function statusPill(s){const cls=["Approved","Confirmed","Paid"].includes(s)?"green":(["Cancelled"].includes(s)?"red":"gold");return `<span class="pill ${cls}">${esc(s)}</span>`;}

function dashboard(){
  const ev=activeEvents(),ex=activeExhibitors();
  const ticks=ex.map(x=>({x,t:C.mailTicks(state,x.id)}));
  const follow=ticks.filter(o=>o.t.followUpDays!=null),bounced=ticks.filter(o=>o.t.bounced>0),replied=ticks.filter(o=>o.t.replied);
  const approved=C.sortEvents(ev.filter(e=>e.status==="Approved"));
  const dupes=[];ex.forEach(x=>{const d=C.findDuplicate(state,x,x.id);if(d&&x.id<d.match.id)dupes.push(x);});
  const attn=[].concat(
    follow.map(o=>`◷ Follow-up due: <b>${esc(o.x.contactPerson)}</b> (${esc(o.x.company)}) — waiting ${o.t.followUpDays} days`),
    bounced.map(o=>`🟠 Bounced mail: <b>${esc(o.x.contactPerson)}</b> (${esc(o.x.email)}) — check address`),
    dupes.map(x=>`⚠ Possible duplicate: <b>${esc(x.contactPerson)}</b> (${esc(x.company)})`));
  return `<h1>Dashboard</h1><div class="sub">LYNXEYE EXHIBITION DATA — exhibitions, exhibitors and mail at a glance.</div>
  ${window.__LYNX_DEMO__?`<div class="demo"><b>Preview with SAMPLE data.</b> All names/companies are fictional. Try Exhibitors → Import CSV, the blue / orange / green / purple ticks, and Mail (DEMO send/sync — nothing real is sent). Your real data is not here.</div>`:""}
  <div class="kpis">
    <div class="kpi"><b>${ev.length}</b><span>Events / Projects</span></div>
    <div class="kpi"><b>${ex.length}</b><span>Exhibitors</span></div>
    <div class="kpi green"><b>${approved.length}</b><span>Approved projects ✓</span></div>
    <div class="kpi"><b>${ticks.reduce((n,o)=>n+o.t.sent,0)}</b><span>Mails sent 🔵</span></div>
    <div class="kpi orange"><b>${bounced.length}</b><span>Bounced 🟠</span></div>
    <div class="kpi green"><b>${replied.length}</b><span>Replied 🟢</span></div>
    <div class="kpi purple"><b>${follow.length}</b><span>Follow-ups due 🟣</span></div>
  </div>
  <div class="grid2">
    <div class="card"><h3>Needs attention</h3>${attn.length?`<ul class="attn">${attn.slice(0,12).map(a=>`<li>${a}</li>`).join("")}</ul>`:"<p class='mut'>Nothing needs attention. 🎉</p>"}</div>
    <div class="card"><h3>Approved projects</h3>${approved.length?approved.map(e=>`<div class="approvedbar">✓ SUCCESS / APPROVED — ${esc(e.exhibitionName)}</div>`).join(""):"<p class='mut'>No approved projects yet. Set an event status to Approved and it will show here in green.</p>"}
    <h3 style="margin-top:16px">Quick actions</h3>
    <button class="btn gold" data-act="add-event">+ Event</button> <button class="btn" data-act="add-exhibitor">+ Exhibitor</button>
    <button class="btn ghost" data-act="goto-import">Import exhibitors CSV</button></div>
  </div>`;
}
function eventsView(){
  let rows=C.sortEvents(activeEvents()).filter(e=>!query||JSON.stringify(e).toLowerCase().includes(query.toLowerCase()));
  return `<h1>Events / Projects</h1><div class="sub">Set status to <b>Approved</b> and the green Success bar appears.</div>
  <div class="toolbar"><input id="q" placeholder="Search events…" value="${esc(query)}"><button class="btn gold" data-act="add-event">+ Add event</button>
  <button class="btn ghost" data-act="export-events">Export CSV</button></div>
  ${rows.map(e=>`<div class="card"><b>${esc(e.exhibitionName)}</b> ${statusPill(e.status)}
    <div class="mut">${esc(e.organizer)} · ${esc(e.venue)} · ${esc(e.city)} ${esc(e.country)} · ${esc(e.dateFrom)} ${e.dateTo?"→ "+esc(e.dateTo):""} · ${esc(e.sector)}</div>
    ${e.status==="Approved"?`<div class="approvedbar">✓ SUCCESS / APPROVED</div>`:""}
    <div class="rowbtns" style="justify-content:flex-start"><button class="btn sm ghost" data-act="edit-event" data-id="${e.id}">Edit</button>
    <button class="btn sm ghost" data-act="view-exhibitors" data-id="${e.id}">Exhibitors (${activeExhibitors().filter(x=>x.eventId===e.id).length})</button>
    <button class="btn sm danger" data-act="del-event" data-id="${e.id}">Delete</button></div></div>`).join("")||"<p class='mut'>No events yet.</p>"}`;
}
function exhibitorsView(){
  let rows=activeExhibitors().filter(x=>
    (!query||JSON.stringify(x).toLowerCase().includes(query.toLowerCase()))&&
    (!statusFilter||x.status===statusFilter)&&(!eventFilter||String(x.eventId)===String(eventFilter)));
  rows.sort((a,b)=>String(a[sortKey]||"").localeCompare(String(b[sortKey]||""))*sortDir);
  const th=(k,label)=>`<th data-sort="${k}">${label}${sortKey===k?(sortDir>0?" ▲":" ▼"):""}</th>`;
  return `<h1>Exhibitors</h1><div class="sub">Ticks: <span style="color:var(--blue)">✓ sent</span> · <span style="color:var(--orange)">✓ bounced</span> · <span style="color:var(--green)">✓ replied + communication count</span> · <span style="color:var(--purple)">◷ follow-up due + days waiting</span></div>
  <div class="toolbar"><input id="q" placeholder="Search contact, company, email…" value="${esc(query)}">
  <select id="statusFilter"><option value="">All statuses</option>${C.EXHIBITOR_STATUSES.map(s=>`<option ${s===statusFilter?"selected":""}>${s}</option>`).join("")}</select>
  ${eventPicker("eventFilter",eventFilter,"All exhibitions")}
  <button class="btn gold" data-act="add-exhibitor">+ Add exhibitor</button>
  <label class="btn ghost" style="display:inline-block">Import CSV (adds)<input type="file" id="csvFile" accept=".csv,text/csv" hidden></label>
  <button class="btn ghost" data-act="export-exhibitors">Export CSV</button>
  <button class="btn ghost" data-act="scan-dupes">Find duplicates</button>
  <button class="btn" data-act="goto-mail">✉ Send mail${selectedIds.size?` (${selectedIds.size} selected)`:" (filtered)"}</button>
  <button class="btn ghost" data-act="sync-mail">↻ Sync mail</button></div>
  <div class="tblwrap"><table><thead><tr>${th("contactPerson","Contact Person")}${th("company","Company")}${th("email","Email")}
  ${th("status","Status")}<th>Exhibition</th><th></th><th title="Sent">🔵</th><th title="Bounced">🟠</th><th title="Replied + count">🟢</th><th title="Follow-up due">🟣</th><th></th></tr></thead>
  <tbody>${rows.map(x=>`<tr><td><b>${esc(x.contactPerson)}</b><div class="mut">${esc(x.designation)}</div></td><td>${esc(x.company)}</td>
  <td>${esc(x.email)}<div class="mut">${esc(x.phone)}</div></td><td>${statusPill(x.status)}</td><td>${esc(eventName(x.eventId)||x.exhibitionName)}</td>
  ${ticksHtml(x)}
  <td style="white-space:nowrap"><button class="btn sm ghost" data-act="mail-menu" data-id="${x.id}">Mail ▾</button>
  <button class="btn sm ghost" data-act="edit-exhibitor" data-id="${x.id}">Edit</button>
  <button class="btn sm danger" data-act="del-exhibitor" data-id="${x.id}">✕</button></td></tr>`).join("")}
  </tbody></table></div><p class="mut">${rows.length} shown · ${activeExhibitors().length} total exhibitors</p>`;
}
function backupView(){
  return `<h1>Backup & Import</h1><div class="sub">Your data, under your control.</div>
  <div class="card"><h3>Backup</h3><p class="mut">Download a dated JSON backup of everything. In the desktop app the database is a SQLite file in your app-data folder; this JSON is your portable copy.</p>
  <button class="btn gold" data-act="backup">⬇ Save dated backup</button></div>
  <div class="card"><h3>Restore / Migrate</h3><p class="mut">Restore a LYNXEYE backup, <b>or migrate your old Exhibition Database backup</b> (<code>.exhibitiondb.json</code>) — Exhibitor Name becomes Contact Person and exhibitions are linked properly. Restoring replaces current data (you will be asked to confirm).</p>
  <label class="btn" style="display:inline-block">Choose backup file<input type="file" id="restoreFile" accept=".json,application/json" hidden></label></div>
  <div class="card"><h3>Settings</h3><label>Follow-up due after (days without reply)
  <input type="number" id="followDays" min="1" max="90" value="${state.settings.followUpDays||5}" style="width:80px"></label>
  <button class="btn ghost" data-act="save-settings">Save</button>
  <p class="mut">Direct mail lives in the <b>✉ Mail</b> section (send from ${esc(state.settings.mailEmail)}, templates, bounce/reply sync). Manual recording via Mail ▾ on an exhibitor still works as a fallback.</p></div>`;
}
/* ---------- Mail (Phase 2) ---------- */
const DEMO=()=>!IS_TAURI;
function currentSelection(){
  return C.selectRecipients(state,{query:mailQ,status:mailStatus,eventId:mailEvent,
    selectedIds:selectedIds.size?[...selectedIds]:null});
}
function finalRecipients(){
  return currentSelection().recipients.filter(x=>!mailExcluded.has(x.id));
}
function mailView(){
  const sel=currentSelection(),recips=finalRecipients();
  const skipped=sel.skippedNoEmail.length+sel.skippedBadEmail.length+sel.skippedDuplicateEmail.length;
  const first=recips[0];
  const unknown=C.unknownPlaceholders(composeSubject+" "+composeBody);
  return `<h1>✉ Mail</h1><div class="sub">Send directly from <b>${esc(state.settings.mailEmail)}</b> (Google Workspace) — ticks update automatically: 🔵 sent · 🟠 bounced · 🟢 replied + count · 🟣 follow-up due.</div>
  ${DEMO()?`<div class="demo"><b>DEMO MODE.</b> This preview cannot send real mail. Send/Sync below are <b>simulated</b> so you can see the ticks move. In the desktop app, mail really sends from ${esc(state.settings.mailEmail)}.</div>`:""}
  <div class="card"><h3>1 · Mail account settings</h3>
    <div class="toolbar">
      <label>Send from <input id="mailEmail" value="${esc(state.settings.mailEmail)}" style="width:240px"></label>
      <label>Google App Password <input id="mailPassword" type="password" placeholder="16 characters" autocomplete="off" style="width:200px"></label>
      <button class="btn ghost sm" data-act="toggle-pw">Show</button>
      <button class="btn gold" data-act="save-credentials">Save password</button>
      <button class="btn" data-act="test-connection">Test connection</button>
      <button class="btn ghost" data-act="clear-credentials">Remove saved</button>
    </div>
    <p class="mut" id="credStatus">${esc(credStatusText||(DEMO()?"Demo: password is not stored anywhere in this preview.":"The App Password is stored only in your computer's secure keychain — never in the database."))}</p>
    <details><summary><b>How to get a Google App Password (one time, 2 minutes)</b></summary>
    <ol class="mut" style="line-height:1.7">
      <li>Sign in to Google as <b>${esc(state.settings.mailEmail)}</b>.</li>
      <li>Turn ON <b>2-Step Verification</b>: myaccount.google.com → Security → 2-Step Verification.</li>
      <li>Open <b>myaccount.google.com/apppasswords</b>, create an app password named “LYNXEYE EXHIBITION DATA”.</li>
      <li>Google shows 16 characters in 4 groups — paste them above (spaces are fine) and press <b>Save password</b>, then <b>Test connection</b>.</li>
      <li>Never use your normal Google password here, and never share the App Password with anyone.</li>
    </ol></details>
    <label class="mut"><input type="checkbox" id="autoSync" ${state.settings.autoSyncMail?"checked":""}> Check for bounces & replies automatically when the app opens</label>
    &nbsp; <label class="mut">Pause between mails (seconds) <input type="number" id="rateSecs" min="0.5" max="10" step="0.5" value="${(state.settings.mailRateLimitMs||1500)/1000}" style="width:70px"></label>
    <button class="btn ghost sm" data-act="save-mail-settings">Save settings</button>
    ${state.settings.lastMailSyncAt?`<span class="mut">Last sync: ${esc(state.settings.lastMailSyncAt.slice(0,16).replace("T"," "))} UTC</span>`:""}
  </div>
  <div class="card"><h3>2 · Templates</h3>
    ${state.templates.map(t=>`<div style="display:flex;gap:8px;align-items:center;margin:6px 0;flex-wrap:wrap">
      <b>${esc(t.name)}</b><span class="mut">${esc(t.subject)}</span>
      <button class="btn sm" data-act="use-template" data-id="${t.id}">Use</button>
      <button class="btn sm ghost" data-act="edit-template" data-id="${t.id}">Edit</button>
      <button class="btn sm danger" data-act="del-template" data-id="${t.id}">✕</button></div>`).join("")||"<p class='mut'>No templates yet.</p>"}
    <button class="btn ghost" data-act="add-template">+ New template</button>
    <span class="mut">Placeholders: ${C.TEMPLATE_PLACEHOLDERS.map(p=>`{{${p}}}`).join(" ")}</span>
  </div>
  <div class="card"><h3>3 · Compose & send</h3>
    <div class="toolbar">
      <input id="mailQ" placeholder="Filter recipients…" value="${esc(mailQ)}">
      <select id="mailStatus"><option value="">All statuses</option>${C.EXHIBITOR_STATUSES.map(s=>`<option ${s===mailStatus?"selected":""}>${s}</option>`).join("")}</select>
      ${eventPicker("mailEvent",mailEvent,"All exhibitions")}
      ${selectedIds.size?`<span class="pill gold">${selectedIds.size} selected in Exhibitors</span><button class="btn sm ghost" data-act="clear-selection">Clear selection</button>`:""}
    </div>
    <p><b>${recips.length} recipient(s)</b> will receive this mail${skipped?` · <span class="mut">${skipped} skipped (${sel.skippedNoEmail.length} no email, ${sel.skippedBadEmail.length} invalid email, ${sel.skippedDuplicateEmail.length} duplicate email)</span>`:""}</p>
    <div class="checklist">${sel.recipients.slice(0,200).map(x=>`<label><input type="checkbox" data-recip="${x.id}" ${mailExcluded.has(x.id)?"":"checked"}>
      ${esc(x.contactPerson)} &lt;${esc(x.email)}&gt; <span class="mut">${esc(x.company)}</span></label>`).join("")||"<p class='mut'>No mailable exhibitors match. Add email addresses or widen the filter.</p>"}
      ${sel.recipients.length>200?`<p class="mut">…and ${sel.recipients.length-200} more (all included unless filtered).</p>`:""}</div>
    <div class="form" style="margin-top:12px">
      <label class="full">Subject<input id="composeSubject" value="${esc(composeSubject)}" placeholder="Invitation: {{Exhibition}} — {{Company}}"></label>
      <label class="full">Message<textarea id="composeBody" rows="9" placeholder="Dear {{ContactPerson}}, …">${esc(composeBody)}</textarea></label>
    </div>
    ${unknown.length?`<div class="warn">⚠ Unknown placeholder(s): ${unknown.map(u=>"{{"+esc(u)+"}}").join(", ")} — these will be sent exactly as typed. Check spelling.</div>`:""}
    ${first?`<div class="card" style="background:#f8fafc"><h3>Preview — first recipient (${esc(first.contactPerson)})</h3>
      <p><b>${esc(C.renderTemplate(composeSubject,first,state.events.find(e=>e.id===first.eventId)))}</b></p>
      <pre style="white-space:pre-wrap;font:inherit">${esc(C.renderTemplate(composeBody,first,state.events.find(e=>e.id===first.eventId)))}</pre></div>`:""}
    <div class="rowbtns" style="justify-content:flex-start">
      <button class="btn gold" data-act="send-mail" ${recips.length?"":"disabled"}>✉ Send to ${recips.length} exhibitor(s)${DEMO()?" (DEMO)":""}</button>
      <button class="btn" data-act="sync-mail">↻ Sync bounces & replies${DEMO()?" (DEMO)":""}</button>
    </div>
    <p class="mut">Sending is rate-limited (pause between mails) to stay within Gmail limits (~2,000/day on Google Workspace; practical bulk pace is lower). Every send is logged against the exhibitor — blue tick + count. Sync checks the ${esc(state.settings.mailEmail)} inbox for delivery failures (orange) and replies (green + communication count). It is polling, not instant push.</p>
  </div>`;
}
function templateForm(t){
  t=t||{name:"",subject:"",body:""};
  const m=modal(`<h2>${t.id?"Edit":"New"} template</h2><form class="form" id="f">
    ${field("Template name *","name",t.name)}
    <label>Placeholders<span class="mut">${C.TEMPLATE_PLACEHOLDERS.map(p=>`{{${p}}}`).join(" ")}</span></label>
    <label class="full">Subject<input name="subject" value="${esc(t.subject)}"></label>
    <label class="full">Message<textarea name="body" rows="10">${esc(t.body)}</textarea></label>
    <div class="rowbtns full"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn gold">Save template</button></div></form>`);
  m.querySelector("[data-close]").onclick=()=>m.remove();
  m.querySelector("#f").onsubmit=ev=>{ev.preventDefault();const d=Object.fromEntries(new FormData(ev.target));
    if(!d.name.trim())return toast("Template name is required.");
    if(t.id)Object.assign(t,d,{updatedAt:new Date().toISOString()});
    else state.templates.push(Object.assign({id:C.uid(state),createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()},d));
    save();m.remove();render();toast("Template saved.");};
}
function renderedRecipients(recips){
  return recips.map(x=>{const ev=state.events.find(e=>e.id===x.eventId);
    return {exhibitorId:x.id,to:x.email,contactPerson:x.contactPerson,
      subject:C.renderTemplate(composeSubject,x,ev),body:C.renderTemplate(composeBody,x,ev)};});
}
async function doSend(recips){
  const rendered=renderedRecipients(recips);
  if(DEMO()){
    const entries=[];
    rendered.forEach((r,i)=>{
      entries.push({exhibitorId:r.exhibitorId,direction:"out",kind:"sent",at:new Date().toISOString(),
        subject:r.subject,messageId:`<demo.${Date.now()}.${i}@lynxeye.ae>`,source:"demo",
        bodyPreview:r.body.slice(0,240)});
      if(/bounce|invalid|no-?such/i.test(r.to))entries.push({exhibitorId:r.exhibitorId,direction:"in",
        kind:"bounced",at:new Date().toISOString(),subject:"Delivery Status Notification (Failure) — DEMO",
        messageId:`<demo-dsn.${Date.now()}.${i}@example>`,source:"demo"});
    });
    C.mergeMailEntries(state,entries);save();render();
    toast(`DEMO: simulated sending to ${rendered.length} exhibitor(s). Blue ticks updated — no real mail sent.`);
    return;
  }
  toast(`Sending to ${rendered.length} exhibitor(s)… please keep the app open.`);
  try{
    const r=await invoke("mail_send",{email:state.settings.mailEmail,recipients:rendered,
      delayMs:state.settings.mailRateLimitMs||1500});
    C.mergeMailEntries(state,r.entries);save();render();
    if(r.failed){modal(`<h2>Sent ${r.sent}, failed ${r.failed}</h2>
      ${r.failures.map(f=>`<div class="warn"><b>${esc(f.to)}</b> — ${esc(f.error)}</div>`).join("")}
      <div class="rowbtns"><button class="btn gold" onclick="this.closest('.modal').remove()">OK</button></div>`);}
    else toast(`✓ Sent to ${r.sent} exhibitor(s). Blue ticks updated.`);
  }catch(e){toast("Send failed: "+e);}
}
async function doSync(){
  if(DEMO()){
    /* Simulate replies for up to 2 exhibitors waiting longest without an answer. */
    const waiting=activeExhibitors().map(x=>({x,t:C.mailTicks(state,x.id)}))
      .filter(o=>o.t.sent>0&&!o.t.replied&&o.t.bounced===0)
      .sort((a,b)=>(b.t.followUpDays||0)-(a.t.followUpDays||0)).slice(0,2);
    if(!waiting.length)return toast("DEMO sync: no simulated replies waiting. Send a demo mail first.");
    const entries=waiting.map((o,i)=>{const last=[...state.mailLog].reverse()
        .find(m=>m.exhibitorId===o.x.id&&m.kind==="sent");
      return {exhibitorId:o.x.id,direction:"in",kind:"replied",at:new Date().toISOString(),
        subject:"Re: "+(last?last.subject:""),messageId:`<demo-reply.${Date.now()}.${i}@example>`,
        inReplyTo:last?last.messageId:"",from:o.x.email,source:"demo",
        bodyPreview:"Thank you for your mail. Please share stand options and prices. (DEMO)"};});
    C.mergeMailEntries(state,entries);state.settings.lastMailSyncAt=new Date().toISOString();
    save();render();
    toast(`DEMO sync: ${entries.length} simulated repl${entries.length===1?"y":"ies"} — green ticks updated. No real mailbox was checked.`);
    return;
  }
  toast("Checking inbox for bounces & replies…");
  try{
    const r=await invoke("mail_sync",{email:state.settings.mailEmail,sinceDays:30,maxMessages:300});
    const merged=C.mergeMailEntries(state,r.entries);
    state.settings.lastMailSyncAt=r.syncedAt;save();render();
    toast(`Sync done: checked ${r.checked} message(s) — ${r.replies} repl${r.replies===1?"y":"ies"}, ${r.bounces} bounce(s), ${merged.added} new tick update(s).`);
  }catch(e){toast("Sync failed: "+e);}
}
function confirmSend(){
  const recips=finalRecipients();
  if(!recips.length)return toast("No recipients selected.");
  if(!composeSubject.trim()||!composeBody.trim())return toast("Write a subject and message first (or Use a template).");
  const secs=Math.ceil(recips.length*((state.settings.mailRateLimitMs||1500)/1000));
  const m=modal(`<h2>${DEMO()?"DEMO — simulate sending":"Send mail"} to ${recips.length} exhibitor(s)?</h2>
    <p>From <b>${esc(state.settings.mailEmail)}</b> · Subject: <b>${esc(composeSubject)}</b></p>
    <p class="mut">${recips.slice(0,5).map(x=>esc(x.contactPerson)+" <"+esc(x.email)+">").join("<br>")}${recips.length>5?`<br>…and ${recips.length-5} more`:""}</p>
    <p class="mut">Estimated time with rate limiting: about ${secs} second(s). Each mail is personalised ({{ContactPerson}} etc.) and logged — blue tick + count.</p>
    <div class="rowbtns"><button class="btn ghost" data-close>Cancel</button>
    <button class="btn gold" data-go>${DEMO()?"Simulate send":"Send now"}</button></div>`);
  m.querySelector("[data-close]").onclick=()=>m.remove();
  m.querySelector("[data-go]").onclick=()=>{m.remove();doSend(recips);};
}
function render(){
  const nav=[["dashboard","▦ Dashboard"],["events","▤ Events / Projects"],["exhibitors","☰ Exhibitors"],["mail","✉ Mail"],["backup","⛁ Backup & Import"]];
  document.getElementById("app").innerHTML=`<div class="layout"><aside class="side">
    <div class="brand">LYNXEYE<small>EXHIBITION DATA</small></div>
    <nav class="nav">${nav.map(n=>`<button data-view="${n[0]}" class="${view===n[0]?"on":""}"><span>${n[1]}</span></button>`).join("")}</nav>
    <p class="mut" style="color:#9db4d4;margin-top:24px">${activeEvents().length} events · ${activeExhibitors().length} exhibitors</p></aside>
    <main class="main">${view==="dashboard"?dashboard():view==="events"?eventsView():view==="exhibitors"?exhibitorsView():view==="mail"?mailView():backupView()}</main></div>`;
  bind();
}
function modal(html){const m=document.createElement("div");m.className="modal";m.innerHTML=`<div class="sheet">${html}</div>`;
  m.addEventListener("click",e=>{if(e.target===m)m.remove();});document.body.appendChild(m);return m;}
/* Native window.confirm() does not show in Tauri WKWebView/WebView2 without the
   dialog plugin (it silently returns false), so use an in-app modal instead. */
function customConfirm(message){return new Promise(resolve=>{
  const m=modal(`<h2>Please confirm</h2><p>${esc(message)}</p>
    <div class="rowbtns"><button class="btn ghost" data-no>Cancel</button><button class="btn gold" data-yes>OK</button></div>`);
  let done=false;
  const onKey=e=>{if(e.key==="Escape"){e.preventDefault();finish(false);}};
  const finish=v=>{if(done)return;done=true;document.removeEventListener("keydown",onKey,true);m.remove();resolve(v);};
  document.addEventListener("keydown",onKey,true);
  m.addEventListener("click",e=>{if(e.target===m)finish(false);});
  m.querySelector("[data-no]").onclick=()=>finish(false);
  m.querySelector("[data-yes]").onclick=()=>finish(true);
  m.querySelector("[data-yes]").focus();});}
const field=(label,name,val,type)=>`<label>${label}<input name="${name}" type="${type||"text"}" value="${esc(val||"")}"></label>`;
function eventForm(e){
  e=e||{status:"Draft",year:new Date().getFullYear()};
  const m=modal(`<h2>${e.id?"Edit":"Add"} Event / Project</h2><form class="form" id="f">
    ${field("Exhibition name *","exhibitionName",e.exhibitionName)}${field("Organizer","organizer",e.organizer)}
    ${field("Venue","venue",e.venue)}${field("Sector","sector",e.sector)}
    ${field("City","city",e.city)}${field("Country","country",e.country)}
    ${field("Date from","dateFrom",e.dateFrom,"date")}${field("Date to","dateTo",e.dateTo,"date")}
    <label>Status<select name="status">${C.EVENT_STATUSES.map(s=>`<option ${s===e.status?"selected":""}>${s}</option>`).join("")}</select></label>
    ${field("Year","year",e.year,"number")}
    <label class="full">Notes<textarea name="notes" rows="3">${esc(e.notes||"")}</textarea></label>
    <div class="rowbtns full"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn gold">Save</button></div></form>`);
  m.querySelector("[data-close]").onclick=()=>m.remove();
  m.querySelector("#f").onsubmit=ev=>{ev.preventDefault();const d=Object.fromEntries(new FormData(ev.target));
    if(!d.exhibitionName.trim())return toast("Exhibition name is required.");
    d.year=Number(d.year)||new Date().getFullYear();
    if(e.id)Object.assign(e,d,{updatedAt:new Date().toISOString()});
    else state.events.push(Object.assign({id:C.uid(state),month:"",deleted:false,createdAt:new Date().toISOString()},d));
    save();m.remove();render();toast(d.status==="Approved"?"✓ Saved — SUCCESS / APPROVED":"Saved.");};
}
function exhibitorForm(x){
  x=x||{status:"Prospect"};
  const m=modal(`<h2>${x.id?"Edit":"Add"} Exhibitor</h2><form class="form" id="f">
    ${field("Contact Person *","contactPerson",x.contactPerson)}${field("Designation","designation",x.designation)}
    ${field("Company","company",x.company)}${field("Category","category",x.category)}
    ${field("Email","email",x.email,"email")}${field("Phone","phone",x.phone)}
    ${field("City","city",x.city)}${field("Country","country",x.country)}
    <label>Exhibition${eventPicker("exhibitorEvent",x.eventId,"— none —")}<input type="hidden" name="eventId" id="exhibitorEventValue" value="${x.eventId||""}"></label>
    <label>Status<select name="status">${C.EXHIBITOR_STATUSES.map(s=>`<option ${s===x.status?"selected":""}>${s}</option>`).join("")}</select></label>
    ${field("Tags","tags",x.tags)}${field("Notes","notes",x.notes)}
    <div class="rowbtns full"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn gold">Save</button></div></form>`);
  m.querySelector("[data-close]").onclick=()=>m.remove();
  bindEventPicker("exhibitorEvent");
  m.querySelector("#f").onsubmit=ev=>{ev.preventDefault();const d=Object.fromEntries(new FormData(ev.target));
    if(!d.contactPerson.trim())return toast("Contact Person is required.");
    d.eventId=d.eventId?Number(d.eventId):null;d.exhibitionName=eventName(d.eventId);
    const dup=C.findDuplicate(state,d,x.id);
    const commit=()=>{if(x.id)Object.assign(x,d,{updatedAt:new Date().toISOString()});
      else state.exhibitors.push(Object.assign({id:C.uid(state),deleted:false,createdAt:new Date().toISOString()},d));
      save();m.remove();render();toast("Saved.");};
    if(dup){const w=modal(`<h2>⚠ Possible duplicate</h2><p>${esc(dup.reason)}: <b>${esc(dup.match.contactPerson)}</b> (${esc(dup.match.company)}, ${esc(dup.match.email)}) already exists.</p>
      <div class="rowbtns"><button class="btn ghost" data-c>Cancel</button><button class="btn danger" data-k>Keep both</button></div>`);
      w.querySelector("[data-c]").onclick=()=>w.remove();w.querySelector("[data-k]").onclick=()=>{w.remove();commit();};}
    else commit();};
}
function mailMenu(x){
  const t=C.mailTicks(state,x.id);
  const m=modal(`<h2>Mail — ${esc(x.contactPerson)}</h2>
    <p class="mut">🔵 Sent ${t.sent} · 🟠 Bounced ${t.bounced} · 🟢 Replied ${t.replied?"yes":"no"} (communications: ${t.commCount}) · 🟣 Follow-up ${t.followUpDays!=null?"due, waiting "+t.followUpDays+" days":"not due"}</p>
    <div class="rowbtns" style="justify-content:flex-start">
    <button class="btn gold" data-send>✉ Send mail to ${esc(x.contactPerson)}</button></div>
    <p class="mut">Or record activity manually (fallback — sending/syncing in ✉ Mail does this automatically):</p>
    <div class="rowbtns" style="justify-content:flex-start">
    <button class="btn" data-k="sent">🔵 Mark sent</button><button class="btn ghost" data-k="bounced">🟠 Mark bounced</button>
    <button class="btn ghost" data-k="replied">🟢 Mark replied</button><button class="btn ghost" data-close>Close</button></div>
    <h3>Mail history</h3>${state.mailLog.filter(v=>v.exhibitorId===x.id).sort((a,b)=>new Date(b.at)-new Date(a.at))
      .map(v=>`<div class="hist"><span class="pill ${v.kind==="replied"?"green":v.kind==="bounced"?"":"gold"}">${v.kind==="sent"?"🔵 sent":v.kind==="bounced"?"🟠 bounced":"🟢 replied"}</span>
        <b>${esc(v.subject||"(no subject)")}</b>
        <div class="mut">${esc(String(v.at||"").slice(0,16).replace("T"," "))} UTC · ${esc(v.direction==="out"?"outgoing":"incoming")}${v.source?" · "+esc(v.source):""}${v.from?" · from "+esc(v.from):""}</div>
        ${v.bodyPreview?`<div class="mut">${esc(v.bodyPreview)}</div>`:""}</div>`).join("")||"<p class='mut'>No mail yet.</p>"}`);
  m.querySelector("[data-close]").onclick=()=>m.remove();
  m.querySelector("[data-send]").onclick=()=>{selectedIds=new Set([x.id]);mailExcluded=new Set();
    m.remove();view="mail";render();toast("Recipient set to "+x.contactPerson+". Choose a template or write your mail.");};
  m.querySelectorAll("[data-k]").forEach(b=>b.onclick=()=>{const kind=b.dataset.k;
    state.mailLog.push({id:C.uid(state),exhibitorId:x.id,kind,direction:kind==="sent"?"out":"in",at:new Date().toISOString(),subject:"(manual record)",source:"manual"});
    if(kind==="sent"&&x.status==="Prospect")x.status="Contacted";
    save();m.remove();render();toast("Recorded: "+kind);});
}
function importPreview(headers,records){
  const mapping=C.guessMapping(headers);
  const fields=[""].concat(C.EXHIBITOR_FIELDS);
  const m=modal(`<h2>Import exhibitors from CSV</h2>
    <p><b>${activeExhibitors().length} existing + ${records.length} in file = ${activeExhibitors().length+records.length}</b> if all are added. Import <b>adds</b> — it never overwrites your existing exhibitors.</p>
    <p class="mut">Check the column matching, then preview duplicates:</p>
    ${headers.map(h=>`<div style="display:flex;gap:10px;align-items:center;margin:6px 0"><b style="min-width:160px">${esc(h)}</b>→
      <select data-map="${esc(h)}">${fields.map(f=>`<option value="${f}" ${mapping[h]===f?"selected":""}>${f==="contactPerson"?"Contact Person":f||"(ignore)"}</option>`).join("")}</select></div>`).join("")}
    <div class="rowbtns"><button class="btn ghost" data-close>Cancel</button><button class="btn gold" data-next>Check duplicates →</button></div>`);
  m.querySelector("[data-close]").onclick=()=>m.remove();
  m.querySelector("[data-next]").onclick=()=>{
    m.querySelectorAll("[data-map]").forEach(s=>mapping[s.dataset.map]=s.value);
    const rows=records.map(r=>C.mapRecord(r,mapping));
    const dupRows=rows.map((r,i)=>({i,r,d:C.findDuplicate(state,r)})).filter(o=>o.d);
    m.remove();
    const decisions={};
    const w=modal(`<h2>Duplicates found: ${dupRows.length}</h2>
      <p>${activeExhibitors().length} existing + ${rows.length-dupRows.length} new${dupRows.length?" + your choices below":""} — choose per duplicate:</p>
      ${dupRows.map(o=>`<div class="warn"><b>${esc(o.r.contactPerson||o.r.company)}</b> (${esc(o.r.email||"")}) — ${esc(o.d.reason)}: matches <b>${esc(o.d.match.contactPerson)}</b> (${esc(o.d.match.company)})
        <select data-dec="${o.i}"><option value="skip">Skip (recommended)</option><option value="merge">Merge into existing</option><option value="keep">Keep both</option></select></div>`).join("")||"<p class='mut'>No duplicates. All rows will be added.</p>"}
      <div class="rowbtns"><button class="btn ghost" data-close>Cancel</button><button class="btn gold" data-go>Import now</button></div>`);
    w.querySelector("[data-close]").onclick=()=>w.remove();
    w.querySelector("[data-go]").onclick=()=>{w.querySelectorAll("[data-dec]").forEach(s=>decisions[s.dataset.dec]=s.value);
      const rep=C.importExhibitors(state,rows,decisions);save();w.remove();view="exhibitors";render();
      toast(`Import done: ${rep.existing} existing + ${rep.added} added = ${rep.total} (${rep.skipped} skipped, ${rep.merged} merged).`);};
  };
}
function bind(){
  document.querySelectorAll("[data-view]").forEach(b=>b.onclick=()=>{view=b.dataset.view;query="";render();});
  const q=document.getElementById("q");if(q)q.oninput=()=>{query=q.value;const p=q.selectionStart;render();const n=document.getElementById("q");n.focus();n.setSelectionRange(p,p);};
  const sf=document.getElementById("statusFilter");if(sf)sf.onchange=()=>{statusFilter=sf.value;render();};
  bindEventPicker("eventFilter",v=>{eventFilter=v;render();});
  document.querySelectorAll("th[data-sort]").forEach(th=>th.onclick=()=>{const k=th.dataset.sort;if(sortKey===k)sortDir*=-1;else{sortKey=k;sortDir=1;}render();});
  const csv=document.getElementById("csvFile");if(csv)csv.onchange=async()=>{const f=csv.files[0];if(!f)return;
    const {headers,records}=C.parseCsv(await f.text());if(!records.length)return toast("No rows found in that CSV.");
    importPreview(headers,records);};
  const rf=document.getElementById("restoreFile");if(rf)rf.onchange=async()=>{const f=rf.files[0];if(!f)return;
    let obj;try{obj=JSON.parse(await f.text());}catch(e){return toast("That file is not valid JSON backup.");}
    if(C.isOldBackup(obj)){const {state:s,report}=C.migrateOldBackup(obj);
      if(await customConfirm(`Migrate old backup? ${report.events} events, ${report.exhibitors} exhibitors`+
        (report.createdEvents.length?`, ${report.createdEvents.length} exhibition(s) created for unmatched names`:"")+
        `. This replaces current data.`)){state=s;save();view="dashboard";render();toast("Migration complete ✓");}}
    else if(obj&&Array.isArray(obj.events)&&Array.isArray(obj.exhibitors)){
      if(await customConfirm("Restore this backup? It replaces current data.")){state=Object.assign(C.emptyState(),obj);save();view="dashboard";render();toast("Restored ✓");}}
    else toast("Unrecognized backup format.");};
  document.querySelectorAll("[data-sel]").forEach(cb=>cb.onchange=()=>{
    const id=Number(cb.dataset.sel);cb.checked?selectedIds.add(id):selectedIds.delete(id);render();});
  document.querySelectorAll("[data-recip]").forEach(cb=>cb.onchange=()=>{
    const id=Number(cb.dataset.recip);cb.checked?mailExcluded.delete(id):mailExcluded.add(id);render();});
  const mq=document.getElementById("mailQ");
  if(mq)mq.oninput=()=>{mailQ=mq.value;const p=mq.selectionStart;render();const n=document.getElementById("mailQ");n.focus();n.setSelectionRange(p,p);};
  const ms=document.getElementById("mailStatus");if(ms)ms.onchange=()=>{mailStatus=ms.value;render();};
  bindEventPicker("mailEvent",v=>{mailEvent=v;render();});
  const cs=document.getElementById("composeSubject");
  if(cs)cs.oninput=()=>{composeSubject=cs.value;};
  const cb2=document.getElementById("composeBody");
  if(cb2){cb2.oninput=()=>{composeBody=cb2.value;};
    cb2.onblur=()=>render();} /* refresh preview/placeholders after editing */
  if(cs)cs.onblur=()=>render();
  if(view==="mail"&&IS_TAURI&&!credStatusText){
    invoke("mail_credentials_status",{email:state.settings.mailEmail})
      .then(st=>{credStatusText=st.hasPassword
        ?"✓ App Password saved in this computer's secure keychain for "+st.email+"."
        :"No App Password saved yet for "+st.email+" — paste it above and press Save password.";
        const el=document.getElementById("credStatus");if(el)el.textContent=credStatusText;})
      .catch(()=>{});}
  document.querySelectorAll("[data-act]").forEach(b=>b.onclick=async()=>{
    const id=Number(b.dataset.id),act=b.dataset.act;
    if(act==="add-event")eventForm();
    else if(act==="edit-event")eventForm(state.events.find(e=>e.id===id));
    else if(act==="del-event"){const e=state.events.find(v=>v.id===id);if(await customConfirm("Delete "+e.exhibitionName+"?")){e.deleted=true;save();render();}}
    else if(act==="view-exhibitors"){eventFilter=String(id);view="exhibitors";render();}
    else if(act==="add-exhibitor")exhibitorForm();
    else if(act==="edit-exhibitor")exhibitorForm(state.exhibitors.find(x=>x.id===id));
    else if(act==="del-exhibitor"){const x=state.exhibitors.find(v=>v.id===id);if(await customConfirm("Delete "+x.contactPerson+"?")){x.deleted=true;save();render();}}
    else if(act==="mail-menu")mailMenu(state.exhibitors.find(x=>x.id===id));
    else if(act==="goto-import"){view="exhibitors";render();toast("Use “Import CSV (adds)” above the exhibitors list.");}
    else if(act==="export-exhibitors"){const rows=activeExhibitors().map(x=>[x.contactPerson,x.designation,x.company,x.category,x.city,x.country,x.phone,x.email,x.status,eventName(x.eventId)||x.exhibitionName,x.tags]);
      download("exhibitors.csv",C.toCsv(["Contact Person","Designation","Company","Category","City","Country","Phone","Email","Status","Exhibition","Tags"],rows),"text/csv");}
    else if(act==="export-events"){const rows=sortedEvents().map(e=>[e.exhibitionName,e.organizer,e.venue,e.sector,e.city,e.country,e.dateFrom,e.dateTo,e.status]);
      download("events.csv",C.toCsv(["Exhibition","Organizer","Venue","Sector","City","Country","Date From","Date To","Status"],rows),"text/csv");}
    else if(act==="scan-dupes"){const ex=activeExhibitors(),found=[];
      ex.forEach(x=>{const d=C.findDuplicate(state,x,x.id);if(d&&x.id<d.match.id)found.push([x,d]);});
      modal(`<h2>Duplicate scan</h2>${found.length?found.map(([x,d])=>`<div class="warn"><b>${esc(x.contactPerson)}</b> (${esc(x.company)}, ${esc(x.email)}) ↔ <b>${esc(d.match.contactPerson)}</b> (${esc(d.match.company)}) — ${esc(d.reason)}
        <button class="btn sm danger" data-remove="${x.id}">Remove first</button></div>`).join(""):"<p>No duplicates found. 🎉</p>"}
        <div class="rowbtns"><button class="btn ghost" onclick="this.closest('.modal').remove()">Close</button></div>`)
        .querySelectorAll("[data-remove]").forEach(btn=>btn.onclick=async()=>{const x=state.exhibitors.find(v=>v.id===Number(btn.dataset.remove));
          if(await customConfirm("Remove duplicate "+x.contactPerson+"?")){x.deleted=true;save();btn.closest(".warn").remove();render();}});}
    else if(act==="backup"){download("LYNXEYE-EXHIBITION-DATA-backup-"+new Date().toISOString().slice(0,10)+".json",JSON.stringify(state,null,2),"application/json");toast("Backup downloaded.");}
    else if(act==="save-settings"){state.settings.followUpDays=Math.max(1,Number(document.getElementById("followDays").value)||5);save();toast("Saved.");}
    else if(act==="goto-mail"){mailExcluded=new Set();view="mail";render();}
    else if(act==="clear-selection"){selectedIds=new Set();render();}
    else if(act==="sync-mail"){doSync();}
    else if(act==="send-mail"){confirmSend();}
    else if(act==="add-template")templateForm();
    else if(act==="edit-template")templateForm(state.templates.find(t=>t.id===id));
    else if(act==="del-template"){const t=state.templates.find(v=>v.id===id);
      if(await customConfirm("Delete template "+t.name+"?")){state.templates=state.templates.filter(v=>v.id!==id);save();render();}}
    else if(act==="use-template"){const t=state.templates.find(v=>v.id===id);
      composeTemplateId=id;composeSubject=t.subject;composeBody=t.body;render();
      toast("Template loaded: "+t.name+" — check the preview, then Send.");}
    else if(act==="toggle-pw"){const f=document.getElementById("mailPassword");
      f.type=f.type==="password"?"text":"password";b.textContent=f.type==="password"?"Show":"Hide";}
    else if(act==="save-mail-settings"){
      state.settings.mailEmail=document.getElementById("mailEmail").value.trim()||C.DEFAULT_MAIL_EMAIL;
      state.settings.autoSyncMail=document.getElementById("autoSync").checked;
      state.settings.mailRateLimitMs=Math.round(Math.min(10,Math.max(0.5,Number(document.getElementById("rateSecs").value)||1.5))*1000);
      credStatusText="";save();render();toast("Mail settings saved.");}
    else if(act==="save-credentials"){
      const email=document.getElementById("mailEmail").value.trim();
      const pw=document.getElementById("mailPassword").value;
      if(!pw)return toast("Paste the 16-character Google App Password first.");
      if(DEMO()){document.getElementById("mailPassword").value="";
        return toast("DEMO: password not stored in this preview. In the desktop app it goes to the OS keychain.");}
      try{await invoke("mail_set_credentials",{email,appPassword:pw});
        state.settings.mailEmail=email;credStatusText="";save();render();
        toast("✓ App Password saved in the secure keychain. Now press Test connection.");}
      catch(e){toast("Could not save: "+e);}}
    else if(act==="test-connection"){
      const email=document.getElementById("mailEmail").value.trim();
      if(DEMO())return toast("DEMO: no real connection to test in this preview.");
      toast("Testing SMTP + IMAP connection to Google…");
      try{const r=await invoke("mail_test_connection",{email});
        state.settings.mailEmail=email;save();
        toast(`✓ Connection OK — SMTP and IMAP working for ${r.email} (inbox: ${r.inboxMessages} messages).`);}
      catch(e){modal(`<h2>Connection test failed</h2><p>${esc(String(e))}</p>
        <div class="rowbtns"><button class="btn gold" onclick="this.closest('.modal').remove()">OK</button></div>`);}}
    else if(act==="clear-credentials"){
      const email=document.getElementById("mailEmail").value.trim();
      if(DEMO())return toast("DEMO: nothing stored in this preview.");
      if(!await customConfirm("Remove the saved App Password for "+email+" from this computer?"))return;
      try{await invoke("mail_clear_credentials",{email});credStatusText="";render();
        toast("Saved App Password removed.");}catch(e){toast("Could not remove: "+e);}}
  });
}
load().then(()=>{render();autoSyncMail();});
})();
