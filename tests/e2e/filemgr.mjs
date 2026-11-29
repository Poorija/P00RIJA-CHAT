/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

import { chromium } from 'playwright';
import { settle } from './_settle.mjs';
import { fileURLToPath } from 'node:url';
import { createChecks } from './_check.mjs';
/* Part of the P00RIJA end-to-end suite. See tests/e2e/README.md.
   Point it somewhere else with PKG_URL=https://host:port npm run test:e2e */
const BASE_URL = process.env.PKG_URL || 'https://localhost:1122';
const SHOTS = process.env.PKG_SHOTS || fileURLToPath(new URL('./screenshots', import.meta.url));
const FIX = fileURLToPath(new URL('./fixtures', import.meta.url));
const PASS = 'Harness#Pass2026!';
const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream'] });
const { results, check } = createChecks({ entry: (n, ok, d) => ({ n, ok, d }) });

async function app(tag, w=1440, h=900) {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: w, height: h },
    permissions: ['microphone'] });
  await ctx.addInitScript(() => { try { localStorage.setItem('poorija_lang','fa'); } catch(e){} window.__clip=[]; window.__err=[];
    window.addEventListener('error', e=>window.__err.push('ERR '+e.message));
    window.addEventListener('unhandledrejection', e=>window.__err.push('REJ '+(e.reason?.message||e.reason))); });
  const page = await ctx.newPage();
  page.on('dialog', d=>d.accept());
  page.on('pageerror', e=>console.log(`   ${tag}!! ${e.message.slice(0,150)}`));
  await page.goto(`${BASE_URL}/index.html`, { waitUntil:'load' });
  /* Not a fixed wait. The service worker reloads a fresh profile once per
     version, and any evaluate in flight when that lands dies with "Execution
     context was destroyed" — read as a crash, not a failure. Waiting for the
     page to hold still is the property actually wanted. */
  await settle(page);
  await page.evaluate((pass)=>{
    const set=(id,v)=>{const el=document.getElementById(id); if(el){el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));}};
    set('setupPassword',pass); set('confirmPassword',pass);
    document.querySelectorAll('#initialSetup select').forEach((s,i)=>{ if(s.options.length>i+1){s.selectedIndex=i+1;s.dispatchEvent(new Event('change',{bubbles:true}));}});
    document.querySelectorAll('#initialSetup input[type="text"]').forEach((inp,i)=>{inp.value='answer'+i;inp.dispatchEvent(new Event('input',{bubbles:true}));});
    const cb=document.getElementById('acceptTermsCheckbox'); if(cb&&!cb.checked){cb.checked=true;cb.dispatchEvent(new Event('change',{bubbles:true}));}
  }, PASS);
  await page.waitForTimeout(400);
  await page.evaluate(()=>document.getElementById('setupBtn')?.click());
  await page.waitForTimeout(2500);
  await instrument(page);
  await page.evaluate(()=>window.switchTab?.('chat'));
  await page.waitForTimeout(800);
  await page.evaluate(()=>document.getElementById('chatConnectBtn')?.click());
  await page.waitForTimeout(6500);
  return page;
}
async function instrument(page) {
  await page.evaluate(() => {
    window.__toasts = [];
    Object.defineProperty(window, '__toasts', { configurable: true, get: () => window.PoorijaApp.toasts.recent().map((e) => `${e.type}: ${e.message}`), set: () => window.PoorijaApp.toasts.clear() });
    const w = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText=(t)=>{window.__clip.push(t); return w(t).catch(()=>{});};
    document.getElementById('mobileInstallGate')?.classList.add('hidden');
  });
}
async function reopen(page) {
  await page.reload({ waitUntil: 'load' });
  await page.waitForTimeout(1800);
  await page.evaluate((p)=>{const el=document.getElementById('unlockPassword'); if(el){el.value=p; el.dispatchEvent(new Event('input',{bubbles:true}));}}, PASS);
  await page.evaluate(()=>window.unlockApp?.());
  await page.waitForTimeout(3000);
  await instrument(page);
  await page.evaluate(()=>window.switchTab?.('chat'));
  await page.waitForTimeout(2500);
  await page.evaluate(()=>document.querySelector('#chatPeerList .chat-peer-card')?.click());
  await page.waitForTimeout(4000);
  return page;
}
const media = (p) => p.evaluate(() => ({
  sticker: [...document.querySelectorAll('.chat-sticker-media')].map(e => e.naturalWidth || (e.tagName==='DIV' ? (e.querySelector('svg')?1:0) : 0)),
  voicePlayers: document.querySelectorAll('.modern-audio-player').length,
  voiceUrls: [...document.querySelectorAll('.modern-audio-player')].map(e => (e.dataset.audioUrl||'').slice(0,5)),
  fileLinks: [...document.querySelectorAll('[data-chat-download-message]')].map(a => (a.getAttribute('href')||'').slice(0,5)),
  missing: document.querySelectorAll('.chat-media-missing').length,
  bubbles: document.querySelectorAll('.chat-message-bubble').length,
}));
// can the browser actually read the bytes back through the URL?
const fetchable = (p) => p.evaluate(async () => {
  const urls = [
    ...[...document.querySelectorAll('.chat-sticker-media')].map(e => e.getAttribute('src')).filter(Boolean),
    ...[...document.querySelectorAll('.modern-audio-player')].map(e => e.dataset.audioUrl).filter(Boolean),
    ...[...document.querySelectorAll('[data-chat-download-message]')].map(a => a.getAttribute('href')).filter(Boolean),
  ];
  const out = [];
  for (const u of urls) {
    try { const r = await fetch(u); const b = await r.blob(); out.push(b.size); }
    catch (e) { out.push('DEAD'); }
  }
  return out;
});

const A = await app('A');
const B = await app('B', 1280, 860);
const idA = await A.evaluate(async ()=>{ await window.copyChatFullIdentity(); return window.__clip.at(-1); });
await B.evaluate(async (x)=>{ document.getElementById('chatStartChatBtn')?.click();
  await new Promise(r=>setTimeout(r,500));
  document.querySelector('[data-chat-manual-json]').value = x;
  document.querySelector('[data-chat-manual-submit]')?.click(); }, idA);
await B.waitForTimeout(2500);
await B.evaluate(()=>document.querySelector('#chatPeerList .chat-peer-card')?.click());
await B.waitForTimeout(4000);
await B.fill('#chatComposer','pairing'); await B.click('#chatSendMessageBtn');
await A.waitForTimeout(4500);
/* A never added B, so B's first message is a message request: A accepts it,
   the way a person would, before it shows in the list (49-message-requests.js). */
await A.evaluate(()=>{ allConversationRecords().filter((r)=>isMessageRequest(r)).forEach((r)=>acceptMessageRequest(r)); });
await A.waitForTimeout(800);
await A.evaluate(()=>document.querySelector('#chatPeerList .chat-peer-card')?.click());
await A.waitForTimeout(3000);


console.log('\n===== staging a few local files =====');
await A.setInputFiles('#chatFileInput', `${FIX}/loose1.png`);
await A.waitForTimeout(3500);
await A.setInputFiles('#chatFileInput', `${FIX}/ring.wav`);
await A.waitForTimeout(3500);
await A.evaluate(()=>document.getElementById('chatComposerPlusBtn')?.click());
await A.waitForTimeout(300);
await A.click('#chatStickerBtn');
await A.waitForTimeout(400);
await A.setInputFiles('#chatStickerInput', `${FIX}/pack.wastickers`);
await A.waitForTimeout(2500);
await A.evaluate(()=>document.querySelector('[data-chat-sticker-send]')?.click());
await A.waitForTimeout(2500);
await A.keyboard.press('Escape');
await A.waitForTimeout(600);

console.log('\n===== 1. the manager opens with a picture of what is stored =====');
await A.evaluate(()=>window.switchTab?.('chat'));
/* One file manager, on a page of its own, reached from the Data page of Settings. */
await A.evaluate(()=>{ window.PoorijaMessenger.go('settings'); window.PoorijaSettingsPages.reset(); window.PoorijaSettingsPages.open('data'); });
await A.waitForTimeout(900);
const dataRows = await A.evaluate(()=>({ files: Boolean(document.querySelector('[data-msgr-page="data"] [data-msgr-row="files"]')), local: Boolean(document.getElementById('chatFileManagerToggle') || document.getElementById('chatFileManager')) }));
check('Data and storage has one file manager row, and no second one in a fold', dataRows.files && !dataRows.local, JSON.stringify(dataRows));
const opened = await A.evaluate(async ()=>{
  document.querySelector('[data-msgr-page="data"] [data-msgr-row="files"]').click();
  await new Promise(r=>setTimeout(r,2500));
  const card=document.getElementById('vaultFileManager');
  return {
    open: !card.classList.contains('hidden') && !document.getElementById('content-vault').classList.contains('hidden') && card.getClientRects().length>0,
    arcs: card.querySelectorAll('.chat-files-arc').length,
    total: card.querySelector('.chat-files-donut-total')?.textContent||'',
    legend: [...card.querySelectorAll('.chat-files-legend-row')].map(r=>r.textContent.replace(/\s+/g,' ').trim()),
    chips: [...card.querySelectorAll('.chat-files-chip')].map(c=>c.textContent.replace(/\s+/g,' ').trim()),
    rows: [...card.querySelectorAll('.chat-files-row')].map(r=>({
      name: r.querySelector('.chat-files-meta b')?.textContent.trim(),
      meta: r.querySelector('.chat-files-meta i')?.textContent.trim(),
      who: r.querySelector('.fm-who')?.textContent.trim() || '',
      thumb: Boolean(r.querySelector('.fm-thumb img')),
      avatar: Boolean(r.querySelector('.fm-who .fm-avatar')),
      src: r.getAttribute('data-file-source'),
      buttons: ['data-file-open','data-file-save','data-file-delete','data-file-pick'].filter((a)=>r.querySelector(`[${a}]`)).length })),
    quota: card.querySelector('.chat-files-quota span')?.getAttribute('style')||'',
  };
});
console.log('  ' + JSON.stringify(opened).slice(0,900));
check('the file manager opens', opened.open, String(opened.open));
check('the donut draws one arc per non-empty category', opened.arcs>=2, `${opened.arcs} arcs`);
check('it reports a total that is not zero', /\d/.test(opened.total) && !/^0\s*B/.test(opened.total), opened.total);
check('every category is in the legend with a size and a share', opened.legend.length===6 && opened.legend.every(l=>/%$/.test(l)), JSON.stringify(opened.legend));
const legendWidths = await A.evaluate(()=>[...document.querySelectorAll('#vaultFileManager .chat-files-legend-name')].map(n=>Math.round(n.getBoundingClientRect().width)));
check('the category names are actually readable, not collapsed', legendWidths.every(w=>w>60), JSON.stringify(legendWidths));
check('the browser quota bar is drawn', /width:\s*\d+%/.test(opened.quota), opened.quota);
check('files are listed with a name, a size and a date', opened.rows.length>=2 && opened.rows.every(r=>r.name && /\d/.test(r.meta||'')), JSON.stringify(opened.rows.slice(0,3)));
check('each row offers a tick, view, save and delete', opened.rows.every(r=>r.buttons===4), JSON.stringify(opened.rows.map(r=>[r.src,r.buttons])));
check('each chat file says whom it was sent to, with their picture', opened.rows.filter(r=>r.src==='vault').every(r=>/ارسال‌شده به|دریافت‌شده از/.test(r.who) && r.avatar), JSON.stringify(opened.rows.map(r=>r.who)));
const thumbs = await A.evaluate(async ()=>{ document.querySelector('#vaultFileManager .fm-list')?.scrollIntoView({ block: 'center' }); for (let i=0;i<40;i+=1){ if (document.querySelector('#vaultFileManager .fm-row .fm-thumb img')) return true; await new Promise(r=>setTimeout(r,250)); } return false; });
check('a picture shows its own small preview', thumbs, '');
check('the sticker pack is listed too, not just attachments', opened.rows.some(r=>r.src==='pack'), JSON.stringify(opened.rows.map(r=>r.src)));

console.log('\n===== 2. filtering by category =====');
const filtered = await A.evaluate(async ()=>{
  document.querySelector('[data-files-category="image"]')?.click();
  await new Promise(r=>setTimeout(r,900));
  const card=document.getElementById('vaultFileManager');
  return {
    chip: card.querySelector('.chat-files-chip.is-on')?.textContent.replace(/\s+/g,' ').trim(),
    rows: [...card.querySelectorAll('.chat-files-row')].map(r=>r.querySelector('.chat-files-meta b')?.textContent.trim()),
    hasClear: Boolean(card.querySelector('[data-files-clear-category]')),
  };
});
console.log('  ' + JSON.stringify(filtered));
check('picking a category narrows the list to it', filtered.rows.length>=1 && filtered.rows.every(n=>/png|jpg|jpeg|webp|loose/i.test(n||'')), JSON.stringify(filtered.rows));
check('and offers to clear that whole group', filtered.hasClear, String(filtered.hasClear));

console.log('\n===== 3. searching by name =====');
const searched = await A.evaluate(async ()=>{
  document.querySelector('[data-files-category="all"]')?.click();
  await new Promise(r=>setTimeout(r,700));
  const box=document.querySelector('[data-files-search]');
  box.value='loose'; box.dispatchEvent(new Event('input',{bubbles:true}));
  await new Promise(r=>setTimeout(r,900));
  return [...document.querySelectorAll('#vaultFileManager .chat-files-row .chat-files-meta b')].map(n=>n.textContent.trim());
});
console.log('  ' + JSON.stringify(searched));
check('search filters the list', searched.length>=1 && searched.every(n=>/loose/i.test(n)), JSON.stringify(searched));

console.log('\n===== 4. saving a file writes it out decrypted =====');
const saved = await A.evaluate(async ()=>{
  window.__saved=[];
  const realClick=HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click=function(){
    if (this.download) { window.__saved.push({name:this.download, href:this.href.slice(0,12)}); return; }
    return realClick.call(this);
  };
  document.querySelector('#vaultFileManager [data-file-save]')?.click();
  await new Promise(r=>setTimeout(r,1500));
  return window.__saved;
});
console.log('  ' + JSON.stringify(saved));
check('save hands the browser a real file', saved.length===1 && saved[0].name && saved[0].href.startsWith('blob:'), JSON.stringify(saved));

console.log('\n===== 5. deleting one file =====');
const deleted = await A.evaluate(async ()=>{
  const box=document.querySelector('[data-files-search]');
  box.value=''; box.dispatchEvent(new Event('input',{bubbles:true}));
  await new Promise(r=>setTimeout(r,900));
  const before=document.querySelectorAll('#vaultFileManager .chat-files-row').length;
  const totalBefore=document.querySelector('.chat-files-donut-total')?.textContent||'';
  document.querySelector('#vaultFileManager [data-file-delete]')?.click();
  await new Promise((r) => setTimeout(r, 600));
  /* Confirm it: the delete goes through the in-page dialog. */
  document.querySelector('.poorija-dialog-ok')?.click();
  await new Promise(r=>setTimeout(r,2200));
  return {before, after: document.querySelectorAll('#vaultFileManager .chat-files-row').length,
    totalBefore, totalAfter: document.querySelector('.chat-files-donut-total')?.textContent||''};
});
console.log('  ' + JSON.stringify(deleted));
check('the file disappears from the list', deleted.after === deleted.before-1, JSON.stringify(deleted));
check('and the chart total goes down with it', deleted.totalBefore!==deleted.totalAfter, `${deleted.totalBefore} -> ${deleted.totalAfter}`);

console.log('\n===== ticking, packing and deleting several =====');
const picked = await A.evaluate(async ()=>{
  const card=document.getElementById('vaultFileManager');
  card.querySelector('[data-files-all]').click();
  await new Promise(r=>setTimeout(r,300));
  const rows=card.querySelectorAll('.fm-row').length;
  const ticked=[...card.querySelectorAll('[data-file-pick]')].filter((b)=>b.checked).length;
  const text=card.querySelector('.fm-selected-count').textContent;
  let archive=null;
  const realClick=HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click=function(){ if (this.download) { archive=fetch(this.href).then((r)=>r.arrayBuffer()).then((b)=>JSZip.loadAsync(b)).then((z)=>({name:this.download, entries:Object.values(z.files).filter((f)=>!f.dir).map((f)=>f.name), sizes:Promise.all(Object.values(z.files).filter((f)=>!f.dir).map((f)=>f.async('uint8array').then((u)=>u.length)))})); return; } return realClick.call(this); };
  card.querySelector('[data-files-bulk="zip"]').click();
  for (let i=0;i<40 && !archive;i+=1) await new Promise(r=>setTimeout(r,250));
  HTMLAnchorElement.prototype.click=realClick;
  const out = archive ? await archive : null;
  return { rows, ticked, text, name: out?.name, entries: out?.entries, sizes: out ? await out.sizes : null };
});
console.log('  ' + JSON.stringify(picked));
check('select all ticks every file', picked.rows>1 && picked.ticked===picked.rows, JSON.stringify(picked));
check('and packs them into one .zip with every file in it', /\.zip$/.test(picked.name||'') && picked.entries?.length===picked.rows && picked.sizes.every((n)=>n>0), JSON.stringify(picked));
const viewer = await A.evaluate(async ()=>{
  const card=document.getElementById('vaultFileManager');
  card.querySelector('[data-files-all]').click();
  const row=[...card.querySelectorAll('.fm-row')].find((r)=>/png/i.test(r.querySelector('.fm-meta b').textContent));
  row.querySelector('.fm-thumb').click();
  await new Promise(r=>setTimeout(r,1200));
  const open=Boolean(document.querySelector('#fileViewer img'));
  document.querySelector('#fileViewer [data-viewer="close"]')?.click();
  return { open, closed: !document.getElementById('fileViewer') };
});
check('a file is looked at inside the app, and closed', viewer.open && viewer.closed, JSON.stringify(viewer));
const people = await A.evaluate(async ()=>{
  const card=()=>document.getElementById('vaultFileManager');
  card().querySelector('[data-files-view="people"]').click();
  await new Promise(r=>setTimeout(r,900));
  const list=[...card().querySelectorAll('.fm-person')].map((p)=>({ name: p.querySelector('b').textContent, meta: p.querySelector('i').textContent, avatar: Boolean(p.querySelector('.fm-avatar')) }));
  card().querySelector('.fm-person')?.click();
  await new Promise(r=>setTimeout(r,900));
  const page={ head: card().querySelector('.fm-person-head b')?.textContent, rows: card().querySelectorAll('.fm-row').length, avatar: Boolean(card().querySelector('.fm-person-head .fm-avatar')) };
  card().querySelector('.fm-back')?.click();
  await new Promise(r=>setTimeout(r,700));
  const back=card().querySelectorAll('.fm-person').length;
  card().querySelector('[data-files-view="files"]').click();
  await new Promise(r=>setTimeout(r,700));
  return { list, page, back };
});
console.log('  ' + JSON.stringify(people));
check('by person: each with a picture, a count and a size', people.list.length>=1 && people.list.every((p)=>p.avatar && /\d/.test(p.meta)), JSON.stringify(people.list));
check('a person opens a page of their files, and back', people.page.rows>=1 && people.page.avatar && people.page.head===people.list[0].name && people.back===people.list.length, JSON.stringify(people.page));

await A.setViewportSize({ width: 390, height: 844 });
const many = await A.evaluate(async ()=>{
  for (let i=0;i<150;i+=1) {
    // eslint-disable-next-line no-await-in-loop
    await persistMessageMedia('many-files', { id: `many-${i}`, type: 'file', name: `doc-${i}.txt`, mime: 'text/plain' }, new Blob([`file ${i}`], { type: 'text/plain' }));
  }
  await renderFileManager();
  const card=document.getElementById('vaultFileManager');
  for (let i=0;i<30;i+=1) {
    card.querySelector('[data-files-more]')?.scrollIntoView();
    // eslint-disable-next-line no-await-in-loop
    await new Promise(r=>setTimeout(r,250));
    if (!card.querySelector('[data-files-more]')) break;
  }
  const rows=card.querySelectorAll('.fm-row');
  const wide=[...rows].filter((r)=>r.getBoundingClientRect().right>window.innerWidth+1).length;
  const list=card.querySelector('.fm-list');
  return { rows: rows.length, total: chatState.fileManagerCache.length, wide, scrollBox: getComputedStyle(list).maxHeight };
});
console.log('  ' + JSON.stringify(many));
check('on a phone every file is listed, in the page itself', many.rows===many.total && many.total>150 && many.scrollBox==='none', JSON.stringify(many));
check('and no row is wider than the screen', many.wide===0, String(many.wide));
await A.screenshot({path:`${SHOTS}/filemanager-phone.png`}).catch(()=>{});
const bulk = await A.evaluate(async ()=>{
  const card=()=>document.getElementById('vaultFileManager');
  const search=card().querySelector('[data-files-search]');
  search.value='doc-'; search.dispatchEvent(new Event('input',{bubbles:true}));
  await new Promise(r=>setTimeout(r,900));
  card().querySelector('[data-files-all]').click();
  await new Promise(r=>setTimeout(r,200));
  card().querySelector('[data-files-bulk="delete"]').click();
  await new Promise(r=>setTimeout(r,600));
  document.querySelector('.poorija-dialog-ok')?.click();
  for (let i=0;i<60;i+=1) { await new Promise(r=>setTimeout(r,500)); if (!chatState.fileManagerCache.some((f)=>f.name.startsWith('doc-'))) break; }
  return { left: chatState.fileManagerCache.filter((f)=>f.name.startsWith('doc-')).length, others: chatState.fileManagerCache.length };
});
check('selected files are deleted together, and only they', bulk.left===0 && bulk.others>=1, JSON.stringify(bulk));
console.log('\n===== a locked chat’s files are not listed =====');
const locked = await A.evaluate(async () => {
  const card = () => document.getElementById('vaultFileManager');
  const search = card().querySelector('[data-files-search]');
  search.value = ''; search.dispatchEvent(new Event('input', { bubbles: true }));
  await renderFileManager();
  const victim = chatState.fileManagerCache.find((file) => file.conversationId);
  if (!victim) return { none: true };
  const of = (list) => list.filter((file) => file.conversationId === victim.conversationId).length;
  const had = of(chatState.fileManagerCache);
  const real = conversationLocked;
  /* Locked after the page was drawn: nothing opens, saves or packs it. */
  conversationLocked = (id) => id === victim.conversationId || real(id);
  const reach = Boolean(findLocalFile(victim.id));
  await viewLocalFile(victim.id);
  const viewer = Boolean(document.getElementById('fileViewer'));
  const packed = (await pickedBlobs(chatState.fileManagerCache.filter((file) => file.id === victim.id))).length;
  await renderFileManager();
  const out = { had, reach, viewer, packed, listed: of(chatState.fileManagerCache), rows: card().querySelectorAll(`.fm-row[data-file-id="${CSS.escape(victim.id)}"]`).length, said: card().querySelector('[data-files-locked]')?.textContent.trim() || '' };
  conversationLocked = real;
  await renderFileManager();
  out.back = of(chatState.fileManagerCache);
  return out;
});
console.log('  ' + JSON.stringify(locked));
check('files of a locked chat are not listed, and the page says some are hidden', locked.had > 0 && locked.listed === 0 && locked.rows === 0 && locked.said.length > 5, JSON.stringify(locked));
check('nor can they be opened or packed from a page drawn before the lock', locked.reach === false && locked.viewer === false && locked.packed === 0, JSON.stringify(locked));
check('and they are back once the chat is open', locked.back === locked.had, JSON.stringify(locked));
await A.setViewportSize({ width: 1440, height: 900 });

console.log('\n===== 6. it survives a reload =====');
await A.reload({waitUntil:'load'});
await A.waitForTimeout(2500);
await A.evaluate((p)=>{const el=document.getElementById('unlockPassword'); if(el){el.value=p;el.dispatchEvent(new Event('input',{bubbles:true}));}},PASS);
await A.evaluate(()=>window.unlockApp?.());
await A.waitForTimeout(5000);
const after = await A.evaluate(async ()=>{
  window.switchTab?.('chat');
  await new Promise(r=>setTimeout(r,800));
  document.querySelector('[data-chat-view="connection"]')?.click();
  await new Promise(r=>setTimeout(r,700));
  window.PoorijaMessenger.go('settings'); window.PoorijaSettingsPages.reset(); window.PoorijaSettingsPages.open('data');
  await new Promise(r=>setTimeout(r,400));
  document.getElementById('chatFileManagerToggle')?.click();
  await new Promise(r=>setTimeout(r,1500));
  return {rows: document.querySelectorAll('#vaultFileManager .chat-files-row').length,
    total: document.querySelector('.chat-files-donut-total')?.textContent||''};
});
console.log('  ' + JSON.stringify(after));
check('the manager still sees the vault after a reload', after.rows>=1 && /\d/.test(after.total), JSON.stringify(after));

await A.evaluate(()=>{const c=document.getElementById('vaultFileManager'); c.scrollIntoView({block:'start'}); window.scrollBy(0,-40);});
await A.waitForTimeout(800);
await A.screenshot({path:`${SHOTS}/filemanager.png`}).catch((e)=>console.log('  shot failed', e.message.slice(0,60)));
const errs = await A.evaluate(()=>window.__err.slice(0,4));
check('no page errors', errs.length===0, JSON.stringify(errs));
const bad=results.filter(r=>!r.ok);
console.log(`\n===== ${bad.length} failed of ${results.length} =====`);
bad.forEach(r=>console.log('  FAIL ' + r.n + (r.d?'  — '+r.d:'')));
await browser.close();
