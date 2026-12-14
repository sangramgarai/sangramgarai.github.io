/* FindMe UI Controller: Mobile-Friendly + Multi-Workspace + Excel/CSV Add-On Import + Notes & Attachments */
const engine = new LabEngine();

const state = {
  currentWsId: null,
  currentNodeAddr: null,
  editMode: false,
  showAddresses: false,
  mobileView: 'map',
  activeObjectUrl: null,
  previewObjectUrl: null,
  route: null,
  currentItems: [],
  filteredItems: [],
  renderLimit: 60,
  pendingRect: null,
  editingHotspotId: null,
  editingItemAddr: null,
  detailItemRef: null,
  draftItemAtts: [],
  draftItemAttsDel: [],
  draftHsAtts: [],
  draftHsAttsDel: [],
  excelSheets: [],
  excelActiveSheetIdx: 0
};

const $ = (id) => document.getElementById(id);

let toastTimer = null;
function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
}

function formatBytes(bytes) {
  if (!bytes && bytes !== 0) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

/* ---------- Boot ---------- */
document.addEventListener('DOMContentLoaded', async () => {
  try {
    setMobileView('map');
    await engine.init();
    bindEvents();
    updateStats();
    const list = engine.getWorkspacesList();
    if (list.length > 0) {
      await selectWorkspace(list[0].id);
    } else {
      const ws = await engine.createWorkspace('My Space');
      await selectWorkspace(ws.id);
    }
    if (engine.db.memoryFallback) {
      showToast('Memory mode active (IndexedDB restricted). Use Export JSON to save.');
    }
  } catch (err) {
    console.error(err);
    alert('FindMe initialization error: ' + err.message);
  }
});

function updateStats() {
  $('statsPill').textContent = `${engine.nodes.size.toLocaleString()} locations · ${engine.itemCount.toLocaleString()} items`;
}

function syncOverlayToImage() {
  const img = $('sceneImg');
  const overlay = $('sceneOverlay');
  if (!img || !overlay) return;
  const w = img.clientWidth;
  const h = img.clientHeight;
  if (w > 0 && h > 0) {
    overlay.style.left = img.offsetLeft + 'px';
    overlay.style.top = img.offsetTop + 'px';
    overlay.style.width = w + 'px';
    overlay.style.height = h + 'px';
  } else {
    overlay.style.width = '0px';
    overlay.style.height = '0px';
  }
}

function setMobileView(view) {
  state.mobileView = view;
  document.body.classList.toggle('mob-view-map', view === 'map');
  document.body.classList.toggle('mob-view-items', view === 'items');
  $('mobNavMap').classList.toggle('active', view === 'map');
  $('mobNavItems').classList.toggle('active', view === 'items');
  if (view === 'map') {
    requestAnimationFrame(syncOverlayToImage);
  }
}

function setEditMode(isEdit) {
  state.editMode = isEdit;
  $('navModeBtn').classList.toggle('active', !isEdit);
  $('editModeBtn').classList.toggle('active', isEdit);
  $('mobNavEdit').classList.toggle('edit-active', isEdit);
  $('mobEditLabel').textContent = isEdit ? 'Done' : 'Edit';
  $('editHint').classList.toggle('hidden', !isEdit);
  $('imageWrapper').classList.toggle('edit-cursor', isEdit);
  if (isEdit) setMobileView('map');
  requestAnimationFrame(syncOverlayToImage);
}

function openMobileSearch() {
  $('searchWrap').classList.add('mob-open');
  $('globalSearch').focus();
}

function closeMobileSearch() {
  $('searchWrap').classList.remove('mob-open');
  $('searchDropdown').classList.add('hidden');
  $('globalSearch').blur();
}

function toggleAddressVisibility() {
  state.showAddresses = !state.showAddresses;
  $('toggleAddrBtn').textContent = state.showAddresses ? 'Addr: Visible' : 'Addr: Hidden';
  if (state.currentWsId && state.currentNodeAddr) {
    const n = engine.getNode(state.currentWsId, state.currentNodeAddr);
    renderBreadcrumbs(state.currentNodeAddr);
    renderPanelHeader(n);
    renderHotspots(n);
    renderItemsList();
    renderRouteBar();
  }
}

/* ---------- Multi-Workspace Bar (No Delete Button — Safe Against Accidental Removal) ---------- */
function renderWorkspaceTabs() {
  const wrap = $('workspaceTabs');
  wrap.innerHTML = '';
  const list = engine.getWorkspacesList();
  const activeWs = engine.getWorkspace(state.currentWsId);
  $('mobileWsName').textContent = activeWs ? activeWs.name : 'Workspace';

  for (const ws of list) {
    const tab = document.createElement('div');
    tab.className = 'ws-tab' + (ws.id === state.currentWsId ? ' active' : '');
    tab.onclick = () => selectWorkspace(ws.id);

    const lbl = document.createElement('span');
    lbl.textContent = ws.name;
    tab.appendChild(lbl);

    const renBtn = document.createElement('button');
    renBtn.type = 'button';
    renBtn.className = 'ws-mini-btn';
    renBtn.title = 'Rename workspace';
    renBtn.textContent = '✎';
    renBtn.onclick = async (e) => {
      e.stopPropagation();
      const next = prompt('Rename workspace:', ws.name);
      if (!next || !next.trim()) return;
      await engine.renameWorkspace(ws.id, next);
      renderWorkspaceTabs();
      if (ws.id === state.currentWsId && !engine.getNode(ws.id, '1')) {
        showEmptyState();
      }
    };
    tab.appendChild(renBtn);
    wrap.appendChild(tab);
  }
}

async function confirmAndDeleteWorkspace(wsId) {
  const ws = engine.getWorkspace(wsId);
  if (!ws) return;
  const ok = confirm(
    `Are you sure you want to permanently DELETE workspace "${ws.name}" and all its photos, items, and attachments?\n\nTip: Click Cancel and Export JSON first if you want a backup.`
  );
  if (!ok) return;
  await engine.deleteWorkspace(wsId);
  if (state.route && state.route.wsId === wsId) exitRoute();
  updateStats();
  const remaining = engine.getWorkspacesList();
  if (remaining.length > 0) {
    await selectWorkspace(remaining[0].id);
  } else {
    const fresh = await engine.createWorkspace('My Space');
    await selectWorkspace(fresh.id);
  }
  showToast(`Deleted workspace "${ws.name}".`);
}

function openWorkspacesModal() {
  const listEl = $('wsModalList');
  listEl.innerHTML = '';
  const list = engine.getWorkspacesList();

  for (const ws of list) {
    const row = document.createElement('div');
    row.className = 'ws-modal-row' + (ws.id === state.currentWsId ? ' active' : '');
    row.onclick = async () => {
      $('workspacesModal').classList.add('hidden');
      await selectWorkspace(ws.id);
    };

    const nameEl = document.createElement('span');
    nameEl.className = 'ws-modal-row-name';
    nameEl.textContent = (ws.id === state.currentWsId ? '● ' : '') + ws.name;
    row.appendChild(nameEl);

    const btns = document.createElement('div');
    btns.className = 'ws-modal-row-btns';

    const renBtn = document.createElement('button');
    renBtn.type = 'button';
    renBtn.className = 'btn btn-ghost btn-sm';
    renBtn.textContent = '✎';
    renBtn.title = 'Rename';
    renBtn.onclick = async (e) => {
      e.stopPropagation();
      const next = prompt('Rename workspace:', ws.name);
      if (!next || !next.trim()) return;
      await engine.renameWorkspace(ws.id, next);
      renderWorkspaceTabs();
      openWorkspacesModal();
    };
    btns.appendChild(renBtn);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-danger-ghost btn-sm';
    delBtn.textContent = '🗑️';
    delBtn.title = 'Delete workspace';
    delBtn.onclick = async (e) => {
      e.stopPropagation();
      await confirmAndDeleteWorkspace(ws.id);
      openWorkspacesModal();
    };
    btns.appendChild(delBtn);

    row.appendChild(btns);
    listEl.appendChild(row);
  }

  // Mirror any HTML-configured preset buttons into the modal for mobile users
  const presetBtns = document.querySelectorAll('#presetTabs .preset-tab[data-json]');
  const presetsWrap = $('wsModalPresetsWrap');
  const presetsList = $('wsModalPresets');
  presetsList.innerHTML = '';
  if (presetBtns.length > 0) {
    presetsWrap.classList.remove('hidden');
    presetBtns.forEach((orig) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'preset-tab';
      b.textContent = orig.textContent;
      b.onclick = async () => {
        $('workspacesModal').classList.add('hidden');
        await openPresetJsonWorkspace(orig);
      };
      presetsList.appendChild(b);
    });
  } else {
    presetsWrap.classList.add('hidden');
  }

  $('workspacesModal').classList.remove('hidden');
}

async function selectWorkspace(wsId, targetNodeAddr = '1') {
  state.currentWsId = wsId;
  renderWorkspaceTabs();
  const node = engine.getNode(wsId, targetNodeAddr) || engine.getNode(wsId, '1');
  if (node) {
    await openNode(node.addr);
  } else {
    state.currentNodeAddr = null;
    showEmptyState();
  }
}

function showEmptyState() {
  const ws = engine.getWorkspace(state.currentWsId);
  $('emptyTitle').textContent = ws ? `Workspace: ${ws.name}` : 'Welcome to FindMe';
  $('emptyState').classList.remove('hidden');
  $('stageSection').classList.add('hidden');
  $('inventoryPanel').classList.add('hidden');
  $('breadcrumbBar').classList.add('hidden');
  $('mobileBottomNav').classList.add('hidden');
}

/* ---------- Preset JSON Loader (Opens in its own workspace — NEVER overwrites) ---------- */
async function openPresetJsonWorkspace(btn) {
  const url = btn.dataset.json;
  const label = btn.textContent.trim();
  if (!url) return;

  const existing = engine.findWorkspaceByPreset(url);
  if (existing) {
    await selectWorkspace(existing.id);
    showToast(`Switched to "${existing.name}".`);
    return;
  }

  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} (${url})`);
    const parsed = await res.json();
    const ws = await engine.importJSONAsNewWorkspace(parsed, label, url);
    updateStats();
    setEditMode(false);
    await selectWorkspace(ws.id);
    showToast(`Opened "${ws.name}" in a new workspace.`);
  } catch (err) {
    if (window.location.protocol === 'file:') {
      alert(
        `Browser blocked loading "${url}" directly from disk (file://).\n\n` +
        `• Use "⬆ JSON" / Menu → Upload JSON when running locally, OR\n` +
        `• Host on GitHub Pages / a local web server.`
      );
    } else {
      alert(`Could not load "${url}": ${err.message}`);
    }
  }
}

/* ---------- Node Navigation & Rendering ---------- */
async function openNode(addr) {
  const node = engine.getNode(state.currentWsId, addr);
  if (!node) return;
  state.currentNodeAddr = addr;
  state.renderLimit = 60;

  $('emptyState').classList.add('hidden');
  $('stageSection').classList.remove('hidden');
  $('inventoryPanel').classList.remove('hidden');
  $('breadcrumbBar').classList.remove('hidden');
  $('mobileBottomNav').classList.remove('hidden');

  renderBreadcrumbs(addr);
  renderPanelHeader(node);
  await renderSceneImage(node);
  await loadNodeItems(addr);
  renderHotspots(node);
  renderRouteBar();
}

function renderBreadcrumbs(addr) {
  const steps = AddrUtil.getPathSteps(addr);
  const wrap = $('breadcrumbs');
  wrap.innerHTML = '';
  steps.forEach((stepAddr, idx) => {
    const n = engine.getNode(state.currentWsId, stepAddr);
    const span = document.createElement('span');
    span.className = 'crumb' + (idx === steps.length - 1 ? ' current' : '');
    span.textContent = (n ? n.name : stepAddr) + (state.showAddresses ? ` [${stepAddr}]` : '');
    span.onclick = () => openNode(stepAddr);
    wrap.appendChild(span);
    if (idx < steps.length - 1) {
      const sep = document.createElement('span');
      sep.className = 'muted';
      sep.textContent = '›';
      wrap.appendChild(sep);
    }
  });
  const hasParent = !!AddrUtil.getParent(addr);
  $('upLevelBtn').disabled = !hasParent;
  $('mobNavUp').disabled = !hasParent;
}

function renderPanelHeader(node) {
  $('panelNodeTitle').textContent = node.name;
  const chip = $('panelNodeAddr');
  chip.textContent = `Addr: ${node.addr}`;
  chip.classList.toggle('hidden', !state.showAddresses);
}

async function renderSceneImage(node) {
  if (state.activeObjectUrl) {
    URL.revokeObjectURL(state.activeObjectUrl);
    state.activeObjectUrl = null;
  }
  const blob = await engine.getImageBlob(node.imageId);
  const img = $('sceneImg');
  const overlay = $('sceneOverlay');
  if (blob) {
    overlay.style.width = '0px';
    overlay.style.height = '0px';
    state.activeObjectUrl = URL.createObjectURL(blob);
    $('imageWrapper').classList.remove('hidden');
    $('noImagePlaceholder').classList.add('hidden');
    await new Promise((resolve) => {
      img.onload = () => {
        syncOverlayToImage();
        resolve();
      };
      img.onerror = () => resolve();
      img.src = state.activeObjectUrl;
      if (img.complete && img.naturalWidth > 0) {
        syncOverlayToImage();
        resolve();
      }
    });
    requestAnimationFrame(syncOverlayToImage);
  } else {
    img.removeAttribute('src');
    overlay.style.width = '0px';
    overlay.style.height = '0px';
    $('imageWrapper').classList.add('hidden');
    $('noImagePlaceholder').classList.remove('hidden');
  }
}

function renderHotspots(node) {
  const layer = $('hotspotLayer');
  layer.innerHTML = '';

  const isRouteHere = state.route && state.route.wsId === state.currentWsId;
  let nextRouteNodeAddr = null;
  let routeTargetItemAddr = null;

  if (isRouteHere) {
    const curStepAddr = state.route.steps[state.route.stepIndex];
    if (curStepAddr === node.addr) {
      nextRouteNodeAddr = state.route.steps[state.route.stepIndex + 1] || null;
      if (!nextRouteNodeAddr) {
        routeTargetItemAddr = state.route.targetItemAddr;
      }
    }
  }

  for (const hs of node.hotspots) {
    const isItemHs = hs.kind === 'item';
    const el = document.createElement('div');
    el.className = 'hotspot' + (isItemHs ? ' kind-item' : ' kind-node') + (hs.y < 8 ? ' label-inside' : '');

    const isNextNodeBeacon = !isItemHs && nextRouteNodeAddr && hs.targetAddr === nextRouteNodeAddr;
    const isFoundItemBeacon = isItemHs && routeTargetItemAddr && hs.targetItemAddr === routeTargetItemAddr;

    if (isNextNodeBeacon || isFoundItemBeacon) {
      el.classList.add('route-target');
    }

    el.style.left = hs.x + '%';
    el.style.top = hs.y + '%';
    el.style.width = hs.w + '%';
    el.style.height = hs.h + '%';
    el.style.setProperty('--hs-color', hs.color || (isItemHs ? '#10b981' : '#3b82f6'));

    const lbl = document.createElement('div');
    lbl.className = 'hotspot-label';

    let title = hs.label;
    let addrTag = '';
    if (isItemHs) {
      const it = state.currentItems.find((i) => i.addr === hs.targetItemAddr);
      if (it) title = it.name;
      addrTag = state.showAddresses ? ` [${hs.targetItemAddr}]` : '';
      lbl.textContent = (isFoundItemBeacon ? '★ FOUND: ' : '🧪 ') + title + addrTag;
    } else {
      const targetNode = engine.getNode(state.currentWsId, hs.targetAddr);
      if (targetNode) title = targetNode.name;
      addrTag = state.showAddresses ? ` [${hs.targetAddr}]` : '';
      lbl.textContent = (isNextNodeBeacon ? '→ NEXT: ' : '') + title + addrTag;
    }
    el.appendChild(lbl);

    el.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (state.editMode) {
        await openHotspotModal(hs);
      } else if (isItemHs) {
        const item = await engine.getItem(state.currentWsId, hs.targetItemAddr);
        if (item) {
          openItemDetailModal(item);
        } else {
          showToast('Linked item was removed. Switch to Edit Map to update this area.');
        }
      } else {
        if (isNextNodeBeacon) state.route.stepIndex++;
        openNode(hs.targetAddr);
      }
    });

    layer.appendChild(el);
  }
  syncOverlayToImage();
}

/* ---------- Excel / CSV Direct Import Modal ---------- */
function openExcelModal() {
  if (!state.currentNodeAddr) {
    alert('Upload a starting photo (Node 1) in this workspace first so items have a location.');
    return;
  }
  const node = engine.getNode(state.currentWsId, state.currentNodeAddr);
  $('excelTargetLoc').textContent = `Adding into: ${engine.getPathLabel(state.currentWsId, node.addr)}`;
  state.excelSheets = [];
  state.excelActiveSheetIdx = 0;
  $('excelFileName').textContent = 'No file selected';
  $('excelConfigWrap').classList.add('hidden');
  $('excelImportSubmitBtn').disabled = true;
  $('excelItemType').value = '';
  $('excelModal').classList.remove('hidden');
}

function populateExcelSheetConfig(sheetIdx) {
  state.excelActiveSheetIdx = sheetIdx;
  const sheet = state.excelSheets[sheetIdx];
  if (!sheet || !sheet.rows.length) return;

  const headers = sheet.rows[0].map((h, i) => (h && h.trim()) ? h.trim() : `Column ${i + 1}`);
  const dataRows = sheet.rows.slice(1);

  const titleSel = $('excelTitleCol');
  const catSel = $('excelCatCol');
  const notesSel = $('excelNotesCol');
  titleSel.innerHTML = '';
  catSel.innerHTML = '<option value="">(Use Item Type above for all rows)</option>';
  notesSel.innerHTML = '<option value="">(Keep all other columns as Key-Value)</option>';

  let guessedTitleIdx = 0;
  headers.forEach((h, i) => {
    const opt1 = document.createElement('option');
    opt1.value = String(i);
    opt1.textContent = h;
    titleSel.appendChild(opt1);

    const opt2 = document.createElement('option');
    opt2.value = String(i);
    opt2.textContent = h;
    catSel.appendChild(opt2);

    const opt3 = document.createElement('option');
    opt3.value = String(i);
    opt3.textContent = h;
    notesSel.appendChild(opt3);

    if (/^(name|title|item|primer|culture|chemical|strain|compound|sample)/i.test(h) && guessedTitleIdx === 0) {
      guessedTitleIdx = i;
    }
  });

  titleSel.value = String(guessedTitleIdx);
  if (!$('excelItemType').value.trim()) {
    $('excelItemType').value = sheet.name && sheet.name !== 'Sheet1' ? sheet.name : 'Item';
  }

  $('excelRowStats').textContent = `${dataRows.length.toLocaleString()} item row${dataRows.length === 1 ? '' : 's'} · ${headers.length} columns`;
  $('excelConfigWrap').classList.remove('hidden');
  $('excelImportSubmitBtn').disabled = dataRows.length === 0;
  renderExcelPreviewTable(headers, dataRows);
}

function renderExcelPreviewTable(headers, dataRows) {
  const tbl = $('excelPreviewTable');
  const titleIdx = parseInt($('excelTitleCol').value, 10);
  const sampleRows = dataRows.slice(0, 5);

  let html = '<thead><tr>';
  headers.forEach((h, i) => {
    html += `<th class="${i === titleIdx ? 'is-title-col' : ''}">${i === titleIdx ? '★ ' : ''}${escapeHtml(h)}</th>`;
  });
  html += '</tr></thead><tbody>';

  for (const r of sampleRows) {
    html += '<tr>';
    headers.forEach((_, i) => {
      html += `<td>${escapeHtml(r[i] ?? '')}</td>`;
    });
    html += '</tr>';
  }
  html += '</tbody>';
  tbl.innerHTML = html;
}

/* ---------- Attachment Rendering & Preview ---------- */
function renderDraftAttachmentList(containerEl, listArr, delArr) {
  containerEl.innerHTML = '';
  if (!listArr.length) {
    containerEl.innerHTML = `<div class="muted small">No files attached yet.</div>`;
    return;
  }
  listArr.forEach((att, idx) => {
    const row = document.createElement('div');
    row.className = 'att-row';
    row.innerHTML = `
      <span class="att-name">📎 ${escapeHtml(att.name)}<span class="att-meta">${formatBytes(att.size)}</span></span>
      <div class="att-actions">
        <button type="button" class="btn btn-danger-ghost btn-sm">Remove</button>
      </div>
    `;
    row.querySelector('button').onclick = () => {
      if (!confirm(`Remove attachment "${att.name}"?`)) return;
      if (att.id) delArr.push(att.id);
      listArr.splice(idx, 1);
      renderDraftAttachmentList(containerEl, listArr, delArr);
    };
    containerEl.appendChild(row);
  });
}

async function openAttachmentPreview(att) {
  const blob = await engine.getAttachmentBlob(att.id);
  if (!blob) return alert('Attachment file could not be found.');

  if (state.previewObjectUrl) {
    URL.revokeObjectURL(state.previewObjectUrl);
    state.previewObjectUrl = null;
  }
  const url = URL.createObjectURL(blob);
  state.previewObjectUrl = url;

  const isImg = (att.type || '').startsWith('image/');
  const isText = (att.type || '').startsWith('text/') || /\.(txt|csv|json|md|log|seq|fasta|fa)$/i.test(att.name);

  if (!isImg && !isText) {
    const a = document.createElement('a');
    a.href = url;
    a.download = att.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    return;
  }

  $('previewTitle').textContent = att.name;
  const body = $('previewBody');
  body.innerHTML = '';
  if (isImg) {
    const img = document.createElement('img');
    img.src = url;
    img.alt = att.name;
    body.appendChild(img);
  } else {
    const pre = document.createElement('pre');
    pre.textContent = await blob.text();
    body.appendChild(pre);
  }

  $('previewDownloadBtn').onclick = () => {
    const a = document.createElement('a');
    a.href = url;
    a.download = att.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };
  $('previewModal').classList.remove('hidden');
}

async function downloadAttachment(att) {
  const blob = await engine.getAttachmentBlob(att.id);
  if (!blob) return alert('Attachment file could not be found.');
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = att.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/* ---------- Item Detail Viewer Modal ---------- */
function openItemDetailModal(item) {
  state.detailItemRef = item;
  $('detailItemName').textContent = item.name;
  $('detailItemCat').textContent = item.category || 'Item';
  const addrEl = $('detailItemAddr');
  addrEl.textContent = `Addr: ${item.addr}`;
  addrEl.classList.toggle('hidden', !state.showAddresses);

  const ws = engine.getWorkspace(item.wsId);
  $('detailItemPath').textContent = `${ws ? ws.name + ' › ' : ''}${engine.getPathLabel(item.wsId, item.nodeAddr)}`;

  if (item.notes && item.notes.trim()) {
    $('detailNotesWrap').classList.remove('hidden');
    $('detailNotesText').textContent = item.notes;
  } else {
    $('detailNotesWrap').classList.add('hidden');
  }

  const tbl = $('detailKvTable');
  tbl.innerHTML = '';
  if (item.fields && item.fields.length) {
    $('detailKvWrap').classList.remove('hidden');
    for (const f of item.fields) {
      const row = document.createElement('div');
      row.className = 'detail-kv-row';
      row.innerHTML = `<span class="detail-kv-key">${escapeHtml(f.k)}</span><span class="detail-kv-val">${escapeHtml(f.v)}</span>`;
      tbl.appendChild(row);
    }
  } else {
    $('detailKvWrap').classList.add('hidden');
  }

  const attWrap = $('detailAttWrap');
  const attList = $('detailAttList');
  attList.innerHTML = '';
  if (item.attachments && item.attachments.length) {
    attWrap.classList.remove('hidden');
    for (const att of item.attachments) {
      const row = document.createElement('div');
      row.className = 'att-row';
      const canPreview = (att.type || '').startsWith('image/') ||
        (att.type || '').startsWith('text/') ||
        /\.(txt|csv|json|md|log|seq|fasta|fa)$/i.test(att.name);
      row.innerHTML = `
        <span class="att-name">📎 ${escapeHtml(att.name)}<span class="att-meta">${formatBytes(att.size)}</span></span>
        <div class="att-actions">
          ${canPreview ? `<button type="button" class="btn btn-secondary btn-sm prev-btn">View</button>` : ''}
          <button type="button" class="btn btn-ghost btn-sm dl-btn">⬇</button>
        </div>
      `;
      const prevBtn = row.querySelector('.prev-btn');
      if (prevBtn) prevBtn.onclick = () => openAttachmentPreview(att);
      row.querySelector('.dl-btn').onclick = () => downloadAttachment(att);
      attList.appendChild(row);
    }
  } else {
    attWrap.classList.add('hidden');
  }

  $('itemDetailModal').classList.remove('hidden');
}

/* ---------- Guided Forward / Backward Route ---------- */
async function startGuidedRoute(doc, startAtRoot = true) {
  const steps = AddrUtil.getPathSteps(doc.nodeAddr);
  state.route = {
    wsId: doc.wsId,
    steps,
    stepIndex: startAtRoot ? 0 : steps.length - 1,
    targetItemAddr: doc.docType === 'item' ? doc.addr : null,
    targetName: doc.name
  };
  closeMobileSearch();
  setEditMode(false);
  await selectWorkspace(doc.wsId, steps[state.route.stepIndex]);
  if (!startAtRoot && doc.docType === 'item') {
    const node = engine.getNode(doc.wsId, doc.nodeAddr);
    const isMappedOnPhoto = (node?.hotspots || []).some((h) => h.kind === 'item' && h.targetItemAddr === doc.addr);
    setMobileView(isMappedOnPhoto ? 'map' : 'items');
  } else {
    setMobileView('map');
  }
}

async function stepRoute(delta) {
  if (!state.route) return;
  const nextIdx = state.route.stepIndex + delta;
  if (nextIdx < 0 || nextIdx >= state.route.steps.length) return;
  state.route.stepIndex = nextIdx;
  if (state.currentWsId !== state.route.wsId) {
    await selectWorkspace(state.route.wsId, state.route.steps[nextIdx]);
  } else {
    await openNode(state.route.steps[nextIdx]);
  }
  setMobileView('map');
}

function exitRoute() {
  state.route = null;
  $('routeBar').classList.add('hidden');
  if (state.currentWsId && state.currentNodeAddr) {
    const n = engine.getNode(state.currentWsId, state.currentNodeAddr);
    if (n) renderHotspots(n);
    renderItemsList();
  }
}

function renderRouteBar() {
  const bar = $('routeBar');
  if (!state.route) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  const { wsId, steps, stepIndex, targetName } = state.route;
  const wsName = engine.getWorkspace(wsId)?.name || '';
  $('routeTargetName').textContent = wsName ? `[${wsName}] ${targetName}` : targetName;
  const arrived = stepIndex === steps.length - 1;
  $('routeStepLabel').textContent = arrived
    ? `Arrived (${stepIndex + 1}/${steps.length})`
    : `Step ${stepIndex + 1}/${steps.length}`;

  const trail = $('routeTrail');
  trail.innerHTML = '';
  steps.forEach((sAddr, i) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'trail-step' + (i === stepIndex ? ' active' : '');
    const nm = engine.getNode(wsId, sAddr)?.name || sAddr;
    chip.textContent = nm + (state.showAddresses ? ` (${sAddr})` : '');
    chip.onclick = async () => {
      state.route.stepIndex = i;
      await selectWorkspace(wsId, sAddr);
    };
    trail.appendChild(chip);
  });

  $('routeBackBtn').disabled = stepIndex <= 0;
  $('routeFwdBtn').disabled = stepIndex >= steps.length - 1;
  requestAnimationFrame(syncOverlayToImage);
}

/* ---------- Inventory List & Custom Key-Value Form ---------- */
async function loadNodeItems(nodeAddr) {
  state.currentItems = await engine.db.getItemsByNodeKey(`${state.currentWsId}::${nodeAddr}`);
  $('mobItemBadge').textContent = state.currentItems.length.toLocaleString();
  $('localFilter').value = '';
  applyLocalFilter();
}

function applyLocalFilter() {
  const q = $('localFilter').value.trim().toLowerCase();
  if (!q) {
    state.filteredItems = state.currentItems;
  } else {
    state.filteredItems = state.currentItems.filter((it) => {
      if (it.name.toLowerCase().includes(q) || (it.category || '').toLowerCase().includes(q)) return true;
      if ((it.notes || '').toLowerCase().includes(q)) return true;
      if ((it.attachments || []).some((a) => a.name.toLowerCase().includes(q))) return true;
      return (it.fields || []).some((f) => f.k.toLowerCase().includes(q) || f.v.toLowerCase().includes(q));
    });
  }
  $('localCount').textContent = `${state.filteredItems.length.toLocaleString()}`;
  renderItemsList();
}

function renderItemsList() {
  const list = $('itemsList');
  list.innerHTML = '';

  const node = state.currentWsId && state.currentNodeAddr
    ? engine.getNode(state.currentWsId, state.currentNodeAddr)
    : null;
  const mappedItemAddrs = new Set(
    (node?.hotspots || []).filter((h) => h.kind === 'item').map((h) => h.targetItemAddr)
  );

  const targetAddr = (state.route && state.route.wsId === state.currentWsId)
    ? state.route.targetItemAddr
    : null;

  let itemsToShow = state.filteredItems.slice(0, state.renderLimit);
  if (targetAddr && !itemsToShow.some((i) => i.addr === targetAddr)) {
    const found = state.filteredItems.find((i) => i.addr === targetAddr);
    if (found) itemsToShow = [found, ...itemsToShow];
  }

  if (!itemsToShow.length) {
    list.innerHTML = `<div class="muted small" style="padding:18px;text-align:center;">No items here yet. Tap <strong>+ Item</strong>, import from <strong>📊 Excel</strong>, or drag a Direct Item area on the photo in Edit Map mode.</div>`;
    $('loadMoreWrap').classList.add('hidden');
    return;
  }

  let highlightedEl = null;
  for (const it of itemsToShow) {
    const card = document.createElement('div');
    card.className = 'item-card' + (it.addr === targetAddr ? ' highlight-item' : '');
    card.onclick = () => openItemDetailModal(it);

    const attCount = (it.attachments || []).length;
    const head = document.createElement('div');
    head.className = 'item-card-head';
    head.innerHTML = `
      <span class="item-name">${escapeHtml(it.name)}</span>
      <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap;justify-content:flex-end;">
        ${attCount ? `<span class="att-count-tag">📎 ${attCount}</span>` : ''}
        ${mappedItemAddrs.has(it.addr) ? `<span class="mapped-tag">On Map</span>` : ''}
        <span class="cat-tag">${escapeHtml(it.category || 'Item')}</span>
      </div>
    `;
    card.appendChild(head);

    if (state.showAddresses) {
      const addrEl = document.createElement('div');
      addrEl.className = 'addr-chip';
      addrEl.textContent = it.addr;
      card.appendChild(addrEl);
    }

    if (it.notes && it.notes.trim()) {
      const noteEl = document.createElement('div');
      noteEl.className = 'item-note-snippet';
      noteEl.textContent = it.notes;
      card.appendChild(noteEl);
    }

    if (it.fields && it.fields.length) {
      const tags = document.createElement('div');
      tags.className = 'kv-tags';
      for (const f of it.fields) {
        const tag = document.createElement('span');
        tag.className = 'kv-tag';
        tag.innerHTML = `<b>${escapeHtml(f.k)}:</b> ${escapeHtml(f.v)}`;
        tags.appendChild(tag);
      }
      card.appendChild(tags);
    }

    list.appendChild(card);
    if (it.addr === targetAddr) highlightedEl = card;
  }

  if (highlightedEl) {
    highlightedEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  $('loadMoreWrap').classList.toggle('hidden', state.filteredItems.length <= state.renderLimit);
}

function addKvRowToContainer(container, k = '', v = '') {
  const row = document.createElement('div');
  row.className = 'kv-row';
  row.innerHTML = `
    <input type="text" class="kv-k" placeholder="Key (e.g. Sequence, Tm, CAS)" value="${escapeAttr(k)}" />
    <input type="text" class="kv-v" placeholder="Value" value="${escapeAttr(v)}" />
    <button type="button" class="icon-btn" title="Remove field">✕</button>
  `;
  row.querySelector('button').onclick = () => row.remove();
  container.appendChild(row);
}

function getPresetKeys(preset) {
  if (preset === 'primer') return ['Sequence (5′-3′)', 'Tm (°C)', 'Conc.', 'Target Gene', 'Box Slot'];
  if (preset === 'culture') return ['Strain', 'Media', 'Passage', 'Storage Temp', 'Resistance'];
  return ['CAS Number', 'Concentration', 'Volume', 'Hazard', 'Expiry'];
}

function openItemModal(existingItem = null) {
  state.editingItemAddr = existingItem ? existingItem.addr : null;
  $('itemModalTitle').textContent = existingItem ? 'Edit Item' : 'Add Item';
  $('itemName').value = existingItem ? existingItem.name : '';
  $('itemCategory').value = existingItem ? (existingItem.category || 'Item') : 'Culture';
  $('itemNotes').value = existingItem ? (existingItem.notes || '') : '';
  $('deleteItemBtn').classList.toggle('hidden', !existingItem);

  const rowsWrap = $('kvRows');
  rowsWrap.innerHTML = '';
  const fields = existingItem?.fields?.length ? existingItem.fields : [{ k: '', v: '' }];
  fields.forEach((f) => addKvRowToContainer(rowsWrap, f.k, f.v));

  state.draftItemAtts = existingItem?.attachments ? existingItem.attachments.map((a) => ({ ...a })) : [];
  state.draftItemAttsDel = [];
  $('itemAttInput').value = '';
  renderDraftAttachmentList($('itemAttList'), state.draftItemAtts, state.draftItemAttsDel);

  $('itemModal').classList.remove('hidden');
  $('itemName').focus();
}

async function commitDraftAttachments(wsId, listArr, delArr) {
  for (const id of delArr) {
    await engine.deleteAttachmentBlob(id);
  }
  const finalAtts = [];
  for (const a of listArr) {
    if (a.file) {
      const id = await engine.saveAttachmentBlob(wsId, a.file);
      finalAtts.push({ id, name: a.name, type: a.type, size: a.size });
    } else if (a.id) {
      finalAtts.push({ id: a.id, name: a.name, type: a.type, size: a.size });
    }
  }
  return finalAtts;
}

/* ---------- Global Fast Search ---------- */
let searchDebounce = null;
function handleGlobalSearch() {
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => {
    const q = $('globalSearch').value.trim();
    const dd = $('searchDropdown');
    if (!q) {
      dd.classList.add('hidden');
      return;
    }

    const { results, total, ms } = engine.index.search(q, 50);
    dd.innerHTML = '';
    const meta = document.createElement('div');
    meta.className = 'search-meta';
    meta.innerHTML = `<span>${total.toLocaleString()} match${total === 1 ? '' : 'es'}</span><span>${ms} ms</span>`;
    dd.appendChild(meta);

    if (!results.length) {
      dd.innerHTML += `<div class="search-row"><span class="muted small">No areas or items matched "${escapeHtml(q)}".</span></div>`;
    } else {
      for (const doc of results) {
        const row = document.createElement('div');
        row.className = 'search-row';
        const isLoc = doc.docType === 'node';
        const wsName = engine.getWorkspace(doc.wsId)?.name || 'Workspace';
        const pathLabel = engine.getPathLabel(doc.wsId, doc.nodeAddr);
        const tagClass = isLoc ? 'loc-tag' : 'cat-tag';
        const icon = isLoc ? '📍 ' : '';
        row.innerHTML = `
          <div class="search-row-main">
            <div class="search-row-title">
              <span>${icon}${escapeHtml(doc.name)}</span>
              <span class="${tagClass}">${escapeHtml(doc.category)}</span>
              <span class="ws-badge">${escapeHtml(wsName)}</span>
            </div>
            <div class="search-row-sub">${escapeHtml(pathLabel)}${state.showAddresses ? ` [${doc.addr}]` : ''}</div>
            ${doc.preview ? `<div class="search-row-sub">${escapeHtml(doc.preview)}</div>` : ''}
          </div>
          <div class="search-row-btns">
            ${doc.nodeAddr !== '1' ? `<button type="button" class="btn btn-primary btn-sm start-route-btn">Start Route</button>` : ''}
            <button type="button" class="btn btn-ghost btn-sm jump-btn">${doc.nodeAddr === '1' ? 'Open' : 'Jump'}</button>
          </div>
        `;
        const routeBtn = row.querySelector('.start-route-btn');
        if (routeBtn) routeBtn.onclick = () => startGuidedRoute(doc, true);
        row.querySelector('.jump-btn').onclick = async () => {
          if (isLoc) {
            closeMobileSearch();
            exitRoute();
            await selectWorkspace(doc.wsId, doc.nodeAddr);
            setMobileView('map');
          } else {
            await startGuidedRoute(doc, false);
          }
        };
        dd.appendChild(row);
      }
    }
    dd.classList.remove('hidden');
  }, 50);
}

/* ---------- Hotspot Drawing & Choice Modal ---------- */
function setupHotspotDrawing() {
  const overlay = $('sceneOverlay');
  const img = $('sceneImg');
  const preview = $('drawPreview');
  let startX = 0, startY = 0, drawing = false;
  let currentRect = null;

  // Keep overlay locked pixel-for-pixel to the rendered image on any resize/layout change
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => syncOverlayToImage());
    ro.observe(img);
    ro.observe($('stageContainer'));
  }
  window.addEventListener('resize', () => requestAnimationFrame(syncOverlayToImage));
  window.addEventListener('orientationchange', () => setTimeout(syncOverlayToImage, 120));

  const getRelPct = (e) => {
    const rect = img.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const pt = (e.touches && e.touches.length) ? e.touches[0] : e;
    return {
      x: Math.max(0, Math.min(100, ((pt.clientX - rect.left) / rect.width) * 100)),
      y: Math.max(0, Math.min(100, ((pt.clientY - rect.top) / rect.height) * 100))
    };
  };

  const onDown = (e) => {
    if (!state.editMode || e.target.closest('.hotspot')) return;
    if (e.button !== undefined && e.button !== 0) return;
    syncOverlayToImage();
    const pt = getRelPct(e);
    if (!pt) return;
    e.preventDefault();
    startX = pt.x;
    startY = pt.y;
    currentRect = { x: startX, y: startY, w: 0, h: 0 };
    drawing = true;
    preview.classList.remove('hidden');
    preview.style.left = startX + '%';
    preview.style.top = startY + '%';
    preview.style.width = '0%';
    preview.style.height = '0%';
  };

  const onMove = (e) => {
    if (!drawing) return;
    const pt = getRelPct(e);
    if (!pt) return;
    e.preventDefault();
    const x = Math.min(startX, pt.x);
    const y = Math.min(startY, pt.y);
    const w = Math.abs(pt.x - startX);
    const h = Math.abs(pt.y - startY);
    currentRect = {
      x: +x.toFixed(4),
      y: +y.toFixed(4),
      w: +w.toFixed(4),
      h: +h.toFixed(4)
    };
    preview.style.left = currentRect.x + '%';
    preview.style.top = currentRect.y + '%';
    preview.style.width = currentRect.w + '%';
    preview.style.height = currentRect.h + '%';
  };

  const onUp = () => {
    if (!drawing) return;
    drawing = false;
    preview.classList.add('hidden');
    if (!currentRect || currentRect.w < 1.2 || currentRect.h < 1.2) {
      currentRect = null;
      return;
    }
    state.pendingRect = currentRect;
    currentRect = null;
    openHotspotModal(null);
  };

  overlay.addEventListener('mousedown', onDown);
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
  overlay.addEventListener('touchstart', onDown, { passive: false });
  window.addEventListener('touchmove', onMove, { passive: false });
  window.addEventListener('touchend', onUp);
  overlay.addEventListener('touchcancel', onUp);
}

function updateHotspotKindUI(kind) {
  const isNode = kind === 'node';
  $('kindOptNode').classList.toggle('active', isNode);
  $('kindOptItem').classList.toggle('active', !isNode);
  $('hsNodeFields').classList.toggle('hidden', !isNode);
  $('hsItemFields').classList.toggle('hidden', isNode);
  document.querySelector(`input[name="hsKind"][value="${kind}"]`).checked = true;
}

function updateHsItemLinkModeUI() {
  const mode = $('hsItemLinkMode').value;
  $('hsExistingItemWrap').classList.toggle('hidden', mode !== 'existing');
  $('hsNewItemWrap').classList.toggle('hidden', mode !== 'new');
}

async function openHotspotModal(existingHs) {
  state.editingHotspotId = existingHs ? existingHs.id : null;
  $('hsPhotoInput').value = '';
  $('hsAttInput').value = '';
  state.draftHsAtts = [];
  state.draftHsAttsDel = [];

  const sel = $('hsExistingItemSelect');
  sel.innerHTML = '';
  if (state.currentItems.length === 0) {
    sel.innerHTML = `<option value="">(No items in this location yet)</option>`;
  } else {
    for (const it of state.currentItems) {
      const opt = document.createElement('option');
      opt.value = it.addr;
      opt.textContent = `${it.name} (${it.category || 'Item'})`;
      sel.appendChild(opt);
    }
  }

  if (existingHs) {
    const kind = existingHs.kind || 'node';
    $('hotspotModalTitle').textContent = kind === 'item' ? 'Edit Direct Item Hotspot' : 'Edit Sub-Location Hotspot';
    $('hsKindSelector').classList.add('hidden');
    updateHotspotKindUI(kind);
    $('hsDeleteBtn').classList.remove('hidden');

    if (kind === 'node') {
      const child = engine.getNode(state.currentWsId, existingHs.targetAddr);
      $('hsName').value = child ? child.name : existingHs.label;
      $('hsColor').value = existingHs.color || '#3b82f6';
      $('hsPhotoStatus').textContent = child?.imageId
        ? 'Photo already attached (choose a file to replace).'
        : 'No photo attached yet.';
      $('hsOpenInsideBtn').classList.remove('hidden');
    } else {
      $('hsOpenInsideBtn').classList.add('hidden');
      $('hsItemColor').value = existingHs.color || '#10b981';
      $('hsItemLinkMode').value = 'new';
      $('hsItemLinkMode').disabled = true;
      updateHsItemLinkModeUI();
      const linkedItem = await engine.getItem(state.currentWsId, existingHs.targetItemAddr);
      $('hsItemName').value = linkedItem ? linkedItem.name : existingHs.label;
      $('hsItemCategory').value = linkedItem ? (linkedItem.category || 'Item') : 'Primer';
      $('hsItemNotes').value = linkedItem ? (linkedItem.notes || '') : '';
      const rows = $('hsKvRows');
      rows.innerHTML = '';
      const fields = linkedItem?.fields?.length ? linkedItem.fields : [{ k: '', v: '' }];
      fields.forEach((f) => addKvRowToContainer(rows, f.k, f.v));
      state.draftHsAtts = linkedItem?.attachments ? linkedItem.attachments.map((a) => ({ ...a })) : [];
      renderDraftAttachmentList($('hsAttList'), state.draftHsAtts, state.draftHsAttsDel);
    }
  } else {
    $('hotspotModalTitle').textContent = 'New Hotspot Area';
    $('hsKindSelector').classList.remove('hidden');
    updateHotspotKindUI('node');
    $('hsName').value = '';
    $('hsColor').value = '#3b82f6';
    $('hsPhotoStatus').textContent = '';
    $('hsItemColor').value = '#10b981';
    $('hsItemLinkMode').disabled = false;
    $('hsItemLinkMode').value = 'new';
    updateHsItemLinkModeUI();
    $('hsItemName').value = '';
    $('hsItemCategory').value = 'Primer';
    $('hsItemNotes').value = '';
    const rows = $('hsKvRows');
    rows.innerHTML = '';
    addKvRowToContainer(rows, '', '');
    renderDraftAttachmentList($('hsAttList'), state.draftHsAtts, state.draftHsAttsDel);
    $('hsDeleteBtn').classList.add('hidden');
    $('hsOpenInsideBtn').classList.add('hidden');
  }

  $('hotspotModal').classList.remove('hidden');
}

/* ---------- Events ---------- */
function bindEvents() {
  setupHotspotDrawing();

  $('mobNavMap').onclick = () => setMobileView('map');
  $('mobNavItems').onclick = () => setMobileView('items');
  $('mobNavEdit').onclick = () => setEditMode(!state.editMode);
  $('mobNavUp').onclick = () => {
    const p = AddrUtil.getParent(state.currentNodeAddr);
    if (p) openNode(p);
  };

  $('mobileSearchBtn').onclick = openMobileSearch;
  $('closeMobileSearchBtn').onclick = closeMobileSearch;

  $('mobileWsBtn').onclick = openWorkspacesModal;
  $('manageWsBtn').onclick = openWorkspacesModal;
  $('menuManageWsBtn').onclick = () => {
    $('dataModal').classList.add('hidden');
    openWorkspacesModal();
  };

  const createNewWorkspaceFlow = async () => {
    const name = prompt('Name for new workspace:', 'New Workspace');
    if (!name || !name.trim()) return;
    const ws = await engine.createWorkspace(name);
    $('workspacesModal').classList.add('hidden');
    await selectWorkspace(ws.id);
    showToast(`Created workspace "${ws.name}".`);
  };
  $('newWorkspaceBtn').onclick = createNewWorkspaceFlow;
  $('wsModalNewBtn').onclick = createNewWorkspaceFlow;
  $('wsModalUploadJsonBtn').onclick = () => {
    $('workspacesModal').classList.add('hidden');
    $('jsonFileInput').click();
  };

  $('deleteWorkspaceBtn').onclick = async () => {
    $('dataModal').classList.add('hidden');
    if (state.currentWsId) await confirmAndDeleteWorkspace(state.currentWsId);
  };

  // Mobile location options modal (⋯)
  $('mobileNodeMoreBtn').onclick = () => {
    const n = engine.getNode(state.currentWsId, state.currentNodeAddr);
    $('nodeMenuTitle').textContent = n ? n.name : 'Location Options';
    $('nodeMenuModal').classList.remove('hidden');
  };
  $('nodeMenuPhotoBtn').onclick = () => {
    $('nodeMenuModal').classList.add('hidden');
    $('replaceImgBtn').click();
  };
  $('nodeMenuRenameBtn').onclick = () => {
    $('nodeMenuModal').classList.add('hidden');
    $('renameNodeBtn').click();
  };
  $('nodeMenuExcelBtn').onclick = () => {
    $('nodeMenuModal').classList.add('hidden');
    openExcelModal();
  };

  document.querySelectorAll('.preset-tab[data-json]').forEach((btn) => {
    btn.onclick = () => openPresetJsonWorkspace(btn);
  });

  $('topUploadJsonBtn').onclick = () => $('jsonFileInput').click();
  $('startImportBtn').onclick = () => $('jsonFileInput').click();
  $('importJsonBtn').onclick = () => $('jsonFileInput').click();

  // Excel import buttons
  $('importExcelBtn').onclick = openExcelModal;
  $('menuImportExcelBtn').onclick = () => {
    $('dataModal').classList.add('hidden');
    openExcelModal();
  };
  $('excelPickFileBtn').onclick = () => $('excelFileInput').click();

  $('excelFileInput').onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      $('excelFileName').textContent = `Parsing ${file.name}...`;
      const sheets = await SpreadsheetParser.parseFile(file);
      state.excelSheets = sheets;
      $('excelFileName').textContent = file.name;

      const sheetSel = $('excelSheetSelect');
      sheetSel.innerHTML = '';
      sheets.forEach((s, idx) => {
        const opt = document.createElement('option');
        opt.value = String(idx);
        opt.textContent = `${s.name} (${Math.max(0, s.rows.length - 1)} rows)`;
        sheetSel.appendChild(opt);
      });
      $('excelSheetRow').classList.toggle('hidden', sheets.length <= 1);

      const baseType = file.name.replace(/\.(xlsx|csv|tsv)$/i, '').replace(/[_-]+/g, ' ').trim();
      $('excelItemType').value = baseType || 'Item';
      populateExcelSheetConfig(0);
    } catch (err) {
      $('excelFileName').textContent = 'No file selected';
      alert('Could not read Excel/CSV: ' + err.message);
    }
  };

  $('excelSheetSelect').onchange = (e) => populateExcelSheetConfig(parseInt(e.target.value, 10));
  $('excelTitleCol').onchange = () => {
    const sheet = state.excelSheets[state.excelActiveSheetIdx];
    if (!sheet) return;
    const headers = sheet.rows[0].map((h, i) => (h && h.trim()) ? h.trim() : `Column ${i + 1}`);
    renderExcelPreviewTable(headers, sheet.rows.slice(1));
  };

  $('excelForm').onsubmit = async (e) => {
    e.preventDefault();
    const sheet = state.excelSheets[state.excelActiveSheetIdx];
    if (!sheet || sheet.rows.length < 2) return;

    const headers = sheet.rows[0].map((h, i) => (h && h.trim()) ? h.trim() : `Column ${i + 1}`);
    const dataRows = sheet.rows.slice(1);
    const titleIdx = parseInt($('excelTitleCol').value, 10);
    const catIdxStr = $('excelCatCol').value;
    const notesIdxStr = $('excelNotesCol').value;
    const catIdx = catIdxStr === '' ? -1 : parseInt(catIdxStr, 10);
    const notesIdx = notesIdxStr === '' ? -1 : parseInt(notesIdxStr, 10);
    const defaultType = $('excelItemType').value.trim() || 'Item';

    const itemsToAdd = [];
    for (const row of dataRows) {
      const title = String(row[titleIdx] ?? '').trim();
      if (!title) continue;
      const category = (catIdx >= 0 && String(row[catIdx] ?? '').trim())
        ? String(row[catIdx]).trim()
        : defaultType;
      const notes = notesIdx >= 0 ? String(row[notesIdx] ?? '').trim() : '';

      const fields = [];
      for (let i = 0; i < headers.length; i++) {
        if (i === titleIdx || i === catIdx || i === notesIdx) continue;
        const val = String(row[i] ?? '').trim();
        if (val) fields.push({ k: headers[i], v: val });
      }
      itemsToAdd.push({ name: title, category, notes, fields });
    }

    if (!itemsToAdd.length) {
      return alert('No non-empty rows found in the selected Title column.');
    }

    const addedCount = await engine.bulkAddItems(state.currentWsId, state.currentNodeAddr, itemsToAdd);
    $('excelModal').classList.add('hidden');
    updateStats();
    await loadNodeItems(state.currentNodeAddr);
    setMobileView('items');
    showToast(`Added ${addedCount.toLocaleString()} "${defaultType}" items! Existing items were kept.`);
  };

  $('navModeBtn').onclick = () => setEditMode(false);
  $('editModeBtn').onclick = () => setEditMode(true);
  $('toggleAddrBtn').onclick = toggleAddressVisibility;
  $('menuToggleAddrBtn').onclick = () => {
    toggleAddressVisibility();
    showToast(state.showAddresses ? 'Hidden addresses are now visible.' : 'Addresses hidden.');
  };

  $('globalSearch').addEventListener('input', handleGlobalSearch);
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.search-wrap')) $('searchDropdown').classList.add('hidden');
  });

  $('routeBackBtn').onclick = () => stepRoute(-1);
  $('routeFwdBtn').onclick = () => stepRoute(1);
  $('routeExitBtn').onclick = exitRoute;

  document.addEventListener('keydown', (e) => {
    if (e.target.matches('input, textarea, select')) {
      if (e.key === 'Escape') {
        $('searchDropdown').classList.add('hidden');
        e.target.blur();
      }
      return;
    }
    if (e.key === '/') {
      e.preventDefault();
      $('globalSearch').focus();
    } else if (e.key === 'ArrowRight' && state.route) {
      stepRoute(1);
    } else if (e.key === 'ArrowLeft' && state.route) {
      stepRoute(-1);
    } else if (e.key === 'Escape') {
      document.querySelectorAll('.modal').forEach((m) => m.classList.add('hidden'));
    }
  });

  $('upLevelBtn').onclick = () => {
    const p = AddrUtil.getParent(state.currentNodeAddr);
    if (p) openNode(p);
  };
  $('renameNodeBtn').onclick = async () => {
    const n = engine.getNode(state.currentWsId, state.currentNodeAddr);
    const next = prompt('Rename location:', n.name);
    if (!next || !next.trim()) return;
    n.name = next.trim();
    await engine.updateNode(n);
    const pAddr = AddrUtil.getParent(n.addr);
    if (pAddr) {
      const parent = engine.getNode(state.currentWsId, pAddr);
      const hs = parent.hotspots.find((h) => h.kind !== 'item' && h.targetAddr === n.addr);
      if (hs) { hs.label = n.name; await engine.updateNode(parent); }
    }
    openNode(n.addr);
  };

  let photoUploadMode = 'root';
  $('startUploadBtn').onclick = () => { photoUploadMode = 'root'; $('photoFileInput').click(); };
  $('replaceImgBtn').onclick = () => { photoUploadMode = 'replace'; $('photoFileInput').click(); };
  $('uploadNodePhotoBtn').onclick = () => { photoUploadMode = 'replace'; $('photoFileInput').click(); };

  $('photoFileInput').onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const blob = await compressImageFile(file);
      if (photoUploadMode === 'root') {
        const ws = engine.getWorkspace(state.currentWsId);
        const name = prompt('Name for starting location:', ws?.name || 'Main Building') || ws?.name || 'Main Building';
        await engine.createRoot(state.currentWsId, name, blob);
        updateStats();
        await openNode('1');
        setEditMode(true);
        showToast('Starting photo added! Drag on the photo to mark areas or direct items.');
      } else {
        const node = engine.getNode(state.currentWsId, state.currentNodeAddr);
        node.imageId = await engine.saveImageBlob(state.currentWsId, blob);
        await engine.updateNode(node);
        await renderSceneImage(node);
        showToast('Photo updated.');
      }
    } catch (err) {
      alert('Failed to process image: ' + err.message);
    }
  };

  $('itemAttInput').onchange = (e) => {
    for (const file of Array.from(e.target.files)) {
      state.draftItemAtts.push({ name: file.name, type: file.type || 'application/octet-stream', size: file.size, file });
    }
    e.target.value = '';
    renderDraftAttachmentList($('itemAttList'), state.draftItemAtts, state.draftItemAttsDel);
  };

  $('hsAttInput').onchange = (e) => {
    for (const file of Array.from(e.target.files)) {
      state.draftHsAtts.push({ name: file.name, type: file.type || 'application/octet-stream', size: file.size, file });
    }
    e.target.value = '';
    renderDraftAttachmentList($('hsAttList'), state.draftHsAtts, state.draftHsAttsDel);
  };

  document.querySelectorAll('input[name="hsKind"]').forEach((r) => {
    r.onchange = () => updateHotspotKindUI(r.value);
  });
  $('hsItemLinkMode').onchange = updateHsItemLinkModeUI;
  $('hsAddKvBtn').onclick = () => addKvRowToContainer($('hsKvRows'), '', '');
  document.querySelectorAll('.chip[data-hs-preset]').forEach((btn) => {
    btn.onclick = () => getPresetKeys(btn.dataset.hsPreset).forEach((k) => addKvRowToContainer($('hsKvRows'), k, ''));
  });

  $('hotspotForm').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const kind = document.querySelector('input[name="hsKind"]:checked').value;
      const parent = engine.getNode(state.currentWsId, state.currentNodeAddr);

      if (kind === 'node') {
        const name = $('hsName').value.trim();
        if (!name) return alert('Please enter a name for this area.');
        const color = $('hsColor').value;
        const file = $('hsPhotoInput').files[0];
        const blob = file ? await compressImageFile(file) : null;

        if (state.editingHotspotId) {
          const hs = parent.hotspots.find((h) => h.id === state.editingHotspotId);
          if (hs) {
            hs.label = name;
            hs.color = color;
            const child = engine.getNode(state.currentWsId, hs.targetAddr);
            if (child) {
              child.name = name;
              if (blob) child.imageId = await engine.saveImageBlob(state.currentWsId, blob);
              await engine.updateNode(child);
            }
            await engine.updateNode(parent);
          }
        } else if (state.pendingRect) {
          await engine.createChildNodeHotspot(state.currentWsId, parent.addr, name, state.pendingRect, color, blob);
          state.pendingRect = null;
        }
        showToast(`Saved sub-location "${name}".`);
      } else {
        const color = $('hsItemColor').value;
        const linkMode = $('hsItemLinkMode').value;

        if (state.editingHotspotId) {
          const hs = parent.hotspots.find((h) => h.id === state.editingHotspotId);
          if (hs) {
            const itemName = $('hsItemName').value.trim();
            if (!itemName) return alert('Please enter an item name.');
            const fields = [];
            $('hsKvRows').querySelectorAll('.kv-row').forEach((r) => {
              const k = r.querySelector('.kv-k').value.trim();
              const v = r.querySelector('.kv-v').value.trim();
              if (k || v) fields.push({ k, v });
            });
            const attachments = await commitDraftAttachments(state.currentWsId, state.draftHsAtts, state.draftHsAttsDel);
            const updated = await engine.saveItem(
              state.currentWsId,
              parent.addr,
              { name: itemName, category: $('hsItemCategory').value, notes: $('hsItemNotes').value, fields, attachments },
              hs.targetItemAddr
            );
            hs.label = updated.name;
            hs.color = color;
            await engine.updateNode(parent);
            showToast(`Updated item "${updated.name}".`);
          }
        } else if (state.pendingRect) {
          let itemRecord = null;
          if (linkMode === 'existing') {
            const selAddr = $('hsExistingItemSelect').value;
            if (!selAddr) return alert('No existing item selected. Switch to "Create New Item".');
            itemRecord = await engine.getItem(state.currentWsId, selAddr);
          } else {
            const itemName = $('hsItemName').value.trim();
            if (!itemName) return alert('Please enter an item name.');
            const fields = [];
            $('hsKvRows').querySelectorAll('.kv-row').forEach((r) => {
              const k = r.querySelector('.kv-k').value.trim();
              const v = r.querySelector('.kv-v').value.trim();
              if (k || v) fields.push({ k, v });
            });
            const attachments = await commitDraftAttachments(state.currentWsId, state.draftHsAtts, state.draftHsAttsDel);
            itemRecord = await engine.saveItem(
              state.currentWsId,
              parent.addr,
              { name: itemName, category: $('hsItemCategory').value, notes: $('hsItemNotes').value, fields, attachments }
            );
          }
          await engine.createItemHotspot(state.currentWsId, parent.addr, itemRecord, state.pendingRect, color);
          state.pendingRect = null;
          showToast(`Mapped item "${itemRecord.name}" on photo.`);
        }
      }

      $('hotspotModal').classList.add('hidden');
      updateStats();
      await loadNodeItems(parent.addr);
      renderHotspots(parent);
    } catch (err) {
      alert('Error saving hotspot: ' + err.message);
    }
  };

  $('hsOpenInsideBtn').onclick = () => {
    const parent = engine.getNode(state.currentWsId, state.currentNodeAddr);
    const hs = parent.hotspots.find((h) => h.id === state.editingHotspotId);
    $('hotspotModal').classList.add('hidden');
    if (hs && hs.kind !== 'item') openNode(hs.targetAddr);
  };

  $('hsDeleteBtn').onclick = async () => {
    const parent = engine.getNode(state.currentWsId, state.currentNodeAddr);
    const hs = parent.hotspots.find((h) => h.id === state.editingHotspotId);
    if (!hs) return;
    if (hs.kind === 'item') {
      if (!confirm(`Remove hotspot box for "${hs.label}"? (The item remains in the list.)`)) return;
      parent.hotspots = parent.hotspots.filter((h) => h.id !== hs.id);
      await engine.updateNode(parent);
    } else {
      if (!confirm(`Delete "${hs.label}" and everything inside it?`)) return;
      await engine.deleteSubtree(state.currentWsId, hs.targetAddr);
    }
    $('hotspotModal').classList.add('hidden');
    updateStats();
    renderHotspots(parent);
    renderItemsList();
  };

  $('detailEditBtn').onclick = () => {
    $('itemDetailModal').classList.add('hidden');
    if (state.detailItemRef) openItemModal(state.detailItemRef);
  };

  $('addItemBtn').onclick = () => openItemModal(null);
  $('localFilter').addEventListener('input', applyLocalFilter);
  $('loadMoreBtn').onclick = () => { state.renderLimit += 60; renderItemsList(); };
  $('addKvRowBtn').onclick = () => addKvRowToContainer($('kvRows'), '', '');

  document.querySelectorAll('.chip[data-preset]').forEach((btn) => {
    btn.onclick = () => getPresetKeys(btn.dataset.preset).forEach((k) => addKvRowToContainer($('kvRows'), k, ''));
  });

  $('itemForm').onsubmit = async (e) => {
    e.preventDefault();
    const fields = [];
    $('kvRows').querySelectorAll('.kv-row').forEach((r) => {
      const k = r.querySelector('.kv-k').value.trim();
      const v = r.querySelector('.kv-v').value.trim();
      if (k || v) fields.push({ k, v });
    });
    const attachments = await commitDraftAttachments(state.currentWsId, state.draftItemAtts, state.draftItemAttsDel);

    await engine.saveItem(
      state.currentWsId,
      state.currentNodeAddr,
      {
        name: $('itemName').value,
        category: $('itemCategory').value,
        notes: $('itemNotes').value,
        fields,
        attachments
      },
      state.editingItemAddr
    );
    $('itemModal').classList.add('hidden');
    updateStats();
    await loadNodeItems(state.currentNodeAddr);
    const n = engine.getNode(state.currentWsId, state.currentNodeAddr);
    if (n) renderHotspots(n);
    showToast('Item saved.');
  };

  $('deleteItemBtn').onclick = async () => {
    if (!state.editingItemAddr || !confirm('Permanently delete this item and its attachments?')) return;
    await engine.deleteItem(state.currentWsId, state.currentNodeAddr, state.editingItemAddr);
    $('itemModal').classList.add('hidden');
    updateStats();
    await loadNodeItems(state.currentNodeAddr);
    const n = engine.getNode(state.currentWsId, state.currentNodeAddr);
    if (n) renderHotspots(n);
  };

  $('dataMenuBtn').onclick = () => {
    $('dataStatus').textContent = '';
    $('dataModal').classList.remove('hidden');
  };

  $('exportJsonBtn').onclick = async () => {
    if (!state.currentWsId) return;
    try {
      $('dataStatus').textContent = 'Packaging workspace JSON...';
      const json = await engine.exportWorkspaceJSON(state.currentWsId);
      const wsName = (engine.getWorkspace(state.currentWsId)?.name || 'findme').replace(/[^a-z0-9_-]+/gi, '_');
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `findme-${wsName}-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      $('dataStatus').textContent = 'Export complete!';
    } catch (err) {
      $('dataStatus').textContent = 'Export failed: ' + err.message;
    }
  };

  $('jsonFileInput').onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const fallbackName = file.name.replace(/\.json$/i, '');
      const ws = await engine.importJSONAsNewWorkspace(parsed, fallbackName, null);
      updateStats();
      $('dataModal').classList.add('hidden');
      setEditMode(false);
      await selectWorkspace(ws.id);
      showToast(`Imported "${ws.name}" as a new workspace!`);
    } catch (err) {
      alert('Import failed: ' + err.message);
    }
  };

  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.onclick = () => $(btn.dataset.close).classList.add('hidden');
  });
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(s) {
  return escapeHtml(s);
}
