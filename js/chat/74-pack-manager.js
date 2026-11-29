/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* Inside the sticker pack manager: one pack, or the GIF shelf, with all that
 * can be done to it, so nothing about stickers has to be done from a chat's
 * panel.
 *
 * The manager itself (16-group-call-signalling.js) lists the packs. This is
 * the page a pack opens: pick some of its stickers or all of them, copy or
 * move them, make a pack of them, choose the cover, mark favourites, delete;
 * share, export or delete the whole pack. The picking is the panel's own set,
 * so every action here is the same one the panel runs. */

const PACK_PAGE_GIFS = '__gifs__';

function packPageElement() {
  return packManagerElement?.querySelector('.packpage') || null;
}
function packPageId() {
  return packPageElement()?.getAttribute('data-page-pack') || '';
}
function packPageRecords(id) {
  if (id === PACK_PAGE_GIFS) return gifShelfOrder(gifLibraryRecords());
  return chatState.stickerPacks.find((item) => item.id === id)?.stickers || [];
}
function packPagePicked(id) {
  return packPageRecords(id).filter((record) => (id === PACK_PAGE_GIFS
    ? gifSelection.has(record.id) : stickerSelection.has(stickerRef(id, record.id))));
}
function clearPackPagePicks() {
  clearStickerSelection();
  setGifPickMode(false);
}

function packPageTool(tool, icon, label, { danger = false, need = 0, exactly = 0 } = {}) {
  return `<button type="button" class="packpage-tool ${danger ? 'is-danger' : ''}" data-packpage-do="${tool}" ${need ? `data-need="${need}"` : ''} ${exactly ? `data-exactly="${exactly}"` : ''}><i class="${icon}" aria-hidden="true"></i><span>${app().escapeHTML(label)}</span></button>`;
}

/* What can be pressed follows what is picked, without drawing the grid again. */
function syncPackPage() {
  const page = packPageElement();
  if (!page) return;
  const id = packPageId();
  const picked = packPagePicked(id).length;
  const total = packPageRecords(id).length;
  page.querySelectorAll('[data-need], [data-exactly]').forEach((button) => {
    button.disabled = button.dataset.exactly ? picked !== Number(button.dataset.exactly) : picked < Number(button.dataset.need);
  });
  const count = page.querySelector('[data-packpage-count]');
  if (count) {
    count.textContent = picked
      ? t(`${picked} از ${total} انتخاب شده`, `${picked} of ${total} selected`)
      : t(`${total} مورد — برای انتخاب بزنید`, `${total} items — tap to select`);
  }
  const all = page.querySelector('[data-packpage-do="all"] span');
  if (all) all.textContent = picked && picked === total ? t('هیچ‌کدام', 'Select none') : t('انتخاب همه', 'Select all');
  page.querySelectorAll('[data-page-cell]').forEach((cell) => {
    const key = cell.getAttribute('data-page-cell');
    const on = id === PACK_PAGE_GIFS ? gifSelection.has(key) : stickerSelection.has(stickerRef(id, key));
    cell.classList.toggle('is-picked', on);
    cell.setAttribute('aria-pressed', String(on));
  });
}

/* Draws the page again after something changed; a pack that is gone takes its
   page with it. */
function renderPackPage(id = packPageId()) {
  const card = packManagerElement?.querySelector('.packman-card');
  if (!card || !id) return;
  const gifs = id === PACK_PAGE_GIFS;
  const pack = gifs ? null : chatState.stickerPacks.find((item) => item.id === id);
  const scroll = packPageElement()?.querySelector('.packman-coverpick-grid')?.scrollTop || 0;
  packPageElement()?.remove();
  if (!gifs && !pack) { renderPackManagerList(); return; }
  const records = packPageRecords(id);
  const page = document.createElement('div');
  page.className = 'packman-coverpick packpage';
  page.setAttribute('data-page-pack', id);
  const title = gifs ? t('گیف‌ها', 'GIFs') : (pack.title || t('پک', 'Pack'));
  page.innerHTML = `
    <div class="packman-head">
      <button type="button" class="packman-back" data-packpage-do="back" aria-label="${app().escapeHTML(t('بازگشت', 'Back'))}"><i class="fas ${document.documentElement.dir === 'rtl' ? 'fa-arrow-right' : 'fa-arrow-left'}" aria-hidden="true"></i></button>
      <h3 dir="auto">${app().escapeHTML(title)}</h3>
    </div>
    <div class="packpage-bar">
      ${gifs
    ? packPageTool('import-gifs', 'fas fa-file-import', t('وارد کردن گیف', 'Import GIFs'))
    : packPageTool('share-pack', 'fas fa-share-nodes', t('ارسال پک', 'Share pack'))
      + packPageTool('export-pack', 'fas fa-download', t('ذخیرهٔ فایل پک', 'Save pack file'))
      + packPageTool('delete-pack', 'fas fa-trash-can', t('حذف پک', 'Delete pack'), { danger: true })}
    </div>
    <div class="packpage-bar">
      <span class="packpage-count" data-packpage-count></span>
      ${packPageTool('all', 'far fa-circle-check', t('انتخاب همه', 'Select all'))}
    </div>
    <div class="packman-coverpick-grid">
      ${records.map((record) => `<button type="button" class="packman-coverpick-cell" data-page-cell="${app().escapeHTML(record.id)}" aria-label="${app().escapeHTML(record.emoji || record.name || '')}">
        ${packCoverHtml({ stickers: [record] }, 'packman-coverpick-media')}
        <span class="packpage-tick" aria-hidden="true"><i class="fas fa-check"></i></span>
      </button>`).join('') || `<p class="packman-note">${app().escapeHTML(t('چیزی این‌جا نیست.', 'Nothing here yet.'))}</p>`}
    </div>
    <div class="packpage-foot">
      ${gifs
    ? packPageTool('gif-copy', 'fas fa-copy', t('کپی در پک', 'Copy to pack'), { need: 1 })
      + packPageTool('gif-delete', 'fas fa-trash', t('حذف', 'Delete'), { need: 1, danger: true })
    : packPageTool('copy', 'fas fa-copy', t('کپی به…', 'Copy to…'), { need: 1 })
      + packPageTool('move', 'fas fa-arrow-right-arrow-left', t('انتقال به…', 'Move to…'), { need: 1 })
      + packPageTool('make', 'fas fa-layer-group', t('ساخت پک', 'Make a pack'), { need: 1 })
      + packPageTool('cover', 'fas fa-image', t('تصویر شاخص', 'Cover'), { exactly: 1 })
      + packPageTool('favourite', 'fas fa-star', t('دلخواه', 'Favourite'), { need: 1 })
      + packPageTool('delete', 'fas fa-trash', t('حذف', 'Delete'), { need: 1, danger: true })}
    </div>`;
  card.appendChild(page);
  const grid = page.querySelector('.packman-coverpick-grid');
  startPackCovers(page, grid);
  grid.scrollTop = scroll;
  syncPackPage();
}

function openPackPage(id) {
  clearPackPagePicks();
  packPageElement()?.remove();
  renderPackPage(id);
}
function closePackPage() {
  clearPackPagePicks();
  packPageElement()?.remove();
  renderPackManagerList();
  renderStickerPanel();
}

async function runPackPageTool(tool) {
  const id = packPageId();
  const pack = chatState.stickerPacks.find((item) => item.id === id);
  if (tool === 'back') { closePackPage(); return; }
  if (tool === 'all') {
    const records = packPageRecords(id);
    const every = packPagePicked(id).length === records.length;
    clearPackPagePicks();
    if (!every) {
      records.forEach((record) => {
        if (id === PACK_PAGE_GIFS) toggleGifPicked(record.id);
        else toggleStickerSelection(id, record.id);
      });
    }
    syncPackPage();
    return;
  }
  if (tool === 'import-gifs') { document.getElementById('chatGifInput')?.click(); return; }
  if (tool === 'gif-copy') {
    const result = await copyPickedGifsToPack();
    if (result) notify(t(`${result.done} گیف در «${result.title}» کپی شد.`, `${result.done} GIF(s) copied into "${result.title}".`), 'success');
    renderPackPage(id);
    return;
  }
  if (tool === 'gif-delete') {
    const count = packPagePicked(id).length;
    if (!count || !await PoorijaDialogs.confirm(t(`${count} گیف حذف شود؟`, `Delete ${count} GIF(s)?`), { okLabel: t('حذف', 'Delete'), cancelLabel: t('انصراف', 'Cancel'), danger: true })) return;
    await deletePickedGifs();
    renderPackPage(id);
    return;
  }
  if (!pack) return;
  if (tool === 'share-pack') { await shareStickerPacks([id]); return; }
  if (tool === 'export-pack') {
    chatDownloadBlob(await buildStickerPackArchive(pack), `${pack.title || 'stickers'}.wastickers`);
    return;
  }
  if (tool === 'delete-pack') {
    if (!await PoorijaDialogs.confirm(t(`پک «${pack.title}» حذف شود؟`, `Delete the "${pack.title}" pack?`), { okLabel: t('حذف', 'Delete'), cancelLabel: t('انصراف', 'Cancel'), danger: true })) return;
    await deleteStickerPack(id);
    closePackPage();
    return;
  }
  const chosen = packPagePicked(id);
  if (!chosen.length) return;
  if (tool === 'copy' || tool === 'move') {
    const move = tool === 'move';
    const target = await chooseStickerTarget({ move });
    if (!target) return;
    const { done } = await copySelectedStickersTo(target, { move });
    const where = target === PACK_PAGE_GIFS ? t('قفسهٔ گیف', 'the GIF shelf') : `«${target.title}»`;
    notify(move ? t(`${done} استیکر به ${where} منتقل شد.`, `${done} sticker(s) moved to ${where}.`)
      : t(`${done} استیکر در ${where} کپی شد.`, `${done} sticker(s) copied into ${where}.`), done ? 'success' : 'warning');
  } else if (tool === 'make') {
    const title = await PoorijaDialogs.prompt(t('نام پک تازه؟', 'A name for the new pack?'), { value: t('پک من', 'My pack') });
    if (title === null) return;
    const made = await buildPackFromSelection(title);
    if (made) notify(t(`پک «${made.title}» با ${made.stickers.length} استیکر ساخته شد.`, `Made "${made.title}" with ${made.stickers.length} sticker(s).`), 'success');
  } else if (tool === 'cover' && chosen.length === 1) {
    if (await setPackCover(id, chosen[0].id)) notify(t(`تصویر شاخص «${pack.title}» عوض شد.`, `"${pack.title}" has a new cover.`), 'success');
  } else if (tool === 'favourite') {
    const every = chosen.every((record) => stickerIsFavourite(id, record.id));
    chosen.forEach((record) => { if (stickerIsFavourite(id, record.id) === every) toggleStickerFavourite(id, record.id); });
    notify(every ? t('از دلخواه‌ها برداشته شد.', 'Removed from favourites.') : t('به دلخواه‌ها افزوده شد.', 'Added to favourites.'), 'success');
  } else if (tool === 'delete') {
    if (!await PoorijaDialogs.confirm(t(`${chosen.length} استیکر حذف شود؟`, `Delete ${chosen.length} sticker(s)?`), { okLabel: t('حذف', 'Delete'), cancelLabel: t('انصراف', 'Cancel'), danger: true })) return;
    await deleteSelectedStickers();
  }
  clearPackPagePicks();
  renderPackPage(id);
}

/* After packs or GIFs change from anywhere (an import that finishes late), an
   open manager shows it. */
function refreshPackManager() {
  if (!packManagerElement) return;
  const list = packManagerElement.querySelector('[data-pack-list]');
  /* A name being typed is not drawn over. */
  if (!list?.contains(document.activeElement)) renderPackManagerList();
  if (packPageElement()) renderPackPage();
}

document.addEventListener('click', (event) => {
  if (!packManagerElement?.contains(event.target)) return;
  const open = event.target.closest('[data-packpage-open]');
  if (open) { openPackPage(open.getAttribute('data-packpage-open')); return; }
  /* The panel's own import question, which asks where from. */
  if (event.target.closest('[data-packpage-import]')) { document.getElementById('chatStickerImportBtn')?.click(); return; }
  const cell = event.target.closest('[data-page-cell]');
  if (cell) {
    const key = cell.getAttribute('data-page-cell');
    if (packPageId() === PACK_PAGE_GIFS) toggleGifPicked(key);
    else toggleStickerSelection(packPageId(), key);
    syncPackPage();
    return;
  }
  const tool = event.target.closest('[data-packpage-do]');
  if (tool) runPackPageTool(tool.getAttribute('data-packpage-do')).catch((error) => console.warn('[Stickers] manager action failed', error));
});

/* ---- published to globalThis (roadmap 2.1, tools/esm-chat.cjs) ---- */
Object.defineProperties(globalThis, {
  "PACK_PAGE_GIFS": { get() { return PACK_PAGE_GIFS; }, set() { throw new TypeError('Assignment to constant variable PACK_PAGE_GIFS.'); }, configurable: true },
  "packPageElement": { get() { return packPageElement; }, set(value) { packPageElement = value; }, configurable: true },
  "packPageId": { get() { return packPageId; }, set(value) { packPageId = value; }, configurable: true },
  "packPageRecords": { get() { return packPageRecords; }, set(value) { packPageRecords = value; }, configurable: true },
  "packPagePicked": { get() { return packPagePicked; }, set(value) { packPagePicked = value; }, configurable: true },
  "clearPackPagePicks": { get() { return clearPackPagePicks; }, set(value) { clearPackPagePicks = value; }, configurable: true },
  "packPageTool": { get() { return packPageTool; }, set(value) { packPageTool = value; }, configurable: true },
  "syncPackPage": { get() { return syncPackPage; }, set(value) { syncPackPage = value; }, configurable: true },
  "renderPackPage": { get() { return renderPackPage; }, set(value) { renderPackPage = value; }, configurable: true },
  "openPackPage": { get() { return openPackPage; }, set(value) { openPackPage = value; }, configurable: true },
  "closePackPage": { get() { return closePackPage; }, set(value) { closePackPage = value; }, configurable: true },
  "runPackPageTool": { get() { return runPackPageTool; }, set(value) { runPackPageTool = value; }, configurable: true },
  "refreshPackManager": { get() { return refreshPackManager; }, set(value) { refreshPackManager = value; }, configurable: true },
});
