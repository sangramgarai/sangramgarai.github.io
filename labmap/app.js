/* LabMap UI Controller v3: Simple HTML-Editable JSON Tabs + Top Upload JSON + Direct Item/Vial Hotspots */
const engine = new LabEngine();

const state = {
  currentNodeAddr: null,
  editMode: false,
  showAddresses: false,
  activeObjectUrl: null,
  route: null, // { steps, stepIndex, targetItemAddr, targetName }
  currentItems: [],
  filteredItems: [],
  renderLimit: 60,
  pendingRect: null,
  editingHotspotId: null,
  editingItemAddr: null,
  detailItemRef: null
};

const $ = (id) => document.getElementById(id);

let toastTimer = null;
function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3000);
}

/* ---------- Boot ---------- */
document.addEventListener('DOMContentLoaded', async () => {
  try {
    await engine.init();
    bindEvents();
    updateStats();
    if (engine.getNode('1')) {
      await openNode('1');
    } else {
      // If hosted on http/https and a preset tab exists, auto-load the first preset tab cleanly
      const firstPreset = document.querySelector('.preset-tab[data-json]');
      if (firstPreset && window.location.protocol !== 'file:') {
        await loadPresetJsonTab(firstPreset, true);
      } else {
        showEmptyState();
      }
    }
    if (engine.db.memoryFallback) {
      showToast('Memory mode active (IndexedDB restricted). Use Export JSON to save.');
    }
  } catch (err) {
    console.error(err);
    alert('LabMap initialization error: ' + err.message);
  }
});

function updateStats() {
  $('statsPill').textContent = `${engine.nodes.size.toLocaleString()} locations · ${engine.itemCount.toLocaleString()} items`;
}

function setActiveSourceBadge(label) {
  const b = $('activeSourceBadge');
  if (!label) {
    b.classList.add('hidden');
    return;
  }
  b.textContent = label;
  b.classList.remove('hidden');
}

function setEditMode(isEdit) {
  state.editMode = isEdit;
  $('navModeBtn').classList.toggle('active', !isEdit);
  $('editModeBtn').classList.toggle('active', isEdit);
  $('editHint').classList.toggle('hidden', !isEdit);
  $('imageWrapper').classList.toggle('edit-cursor', isEdit);
}

function showEmptyState() {
  $('emptyState').classList.remove('hidden');
  $('stageSection').classList.add('hidden');
  $('inventoryPanel').classList.add('hidden');
  $('breadcrumbBar').classList.add('hidden');
  exitRoute();
}

/* ---------- Load Preset JSON from HTML Tab Button ---------- */
async function loadPresetJsonTab(btn, silentOnFail = false) {
  const url = btn.dataset.json;
  if (!url) return;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} (${url})`);
    const parsed = await res.json();
    await engine.importJSONObject(parsed);

    document.querySelectorAll('.preset-tab').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    setActiveSourceBadge(`Loaded: ${btn.textContent.trim()}`);
    exitRoute();
    setEditMode(false);
    updateStats();

    if (engine.getNode('1')) {
      await openNode('1');
      showToast(`Loaded "${btn.textContent.trim()}".`);
    } else {
      showEmptyState();
    }
  } catch (err) {
    if (silentOnFail) {
      showEmptyState();
      return;
    }
    if (window.location.protocol === 'file:') {
      alert(
        `Browser blocked loading "${url}" directly from disk (file://).

` +
        `• Use the "⬆ Upload JSON" button at the top when running locally, OR
` +
        `• Open via GitHub Pages / a local web server (e.g. VS Code Live Server).`
      );
    } else {
      alert(`Could not load "${url}": ${err.message}`);
    }
  }
}

/* ---------- Node Navigation & Rendering ---------- */
async function openNode(addr) {
  const node = engine.getNode(addr);
  if (!node) return;
  state.currentNodeAddr = addr;
  state.renderLimit = 60;

  $('emptyState').classList.add('hidden');
  $('stageSection').classList.remove('hidden');
  $('inventoryPanel').classList.remove('hidden');
  $('breadcrumbBar').classList.remove('hidden');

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
    const n = engine.getNode(stepAddr);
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
  $('upLevelBtn').disabled = !AddrUtil.getParent(addr);
  $('deleteNodeBtn').disabled = addr === '1';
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
  if (blob) {
    state.activeObjectUrl = URL.createObjectURL(blob);
    img.src = state.activeObjectUrl;
    $('imageWrapper').classList.remove('hidden');
    $('noImagePlaceholder').classList.add('hidden');
  } else {
    img.removeAttribute('src');
    $('imageWrapper').classList.add('hidden');
    $('noImagePlaceholder').classList.remove('hidden');
  }
}

function renderHotspots(node) {
  const layer = $('hotspotLayer');
  layer.innerHTML = '';

  let nextRouteNodeAddr = null;
  let routeTargetItemAddr = null;

  if (state.route) {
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
    el.className = 'hotspot' + (isItemHs ? ' kind-item' : ' kind-node');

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
      const targetNode = engine.getNode(hs.targetAddr);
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
        const item = await engine.getItem(hs.targetItemAddr);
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
}

/* ---------- Item Detail Viewer Modal ---------- */
function openItemDetailModal(item) {
  state.detailItemRef = item;
  $('detailItemName').textContent = item.name;
  $('detailItemCat').textContent = item.category || 'Item';
  const addrEl = $('detailItemAddr');
  addrEl.textContent = `Addr: ${item.addr}`;
  addrEl.classList.toggle('hidden', !state.showAddresses);

  $('detailItemPath').textContent = engine.getPathLabel(item.nodeAddr);

  const tbl = $('detailKvTable');
  tbl.innerHTML = '';
  if (item.fields && item.fields.length) {
    for (const f of item.fields) {
      const row = document.createElement('div');
      row.className = 'detail-kv-row';
      row.innerHTML = `<span class="detail-kv-key">${escapeHtml(f.k)}</span><span class="detail-kv-val">${escapeHtml(f.v)}</span>`;
      tbl.appendChild(row);
    }
  } else {
    tbl.innerHTML = `<div class="muted small">No custom properties added yet. Click "Edit Item" to add details.</div>`;
  }

  $('itemDetailModal').classList.remove('hidden');
}

/* ---------- Guided Forward / Backward Route (Searchable Items Only) ---------- */
async function startGuidedRoute(doc, startAtRoot = true) {
  const steps = AddrUtil.getPathSteps(doc.nodeAddr);
  state.route = {
    steps,
    stepIndex: startAtRoot ? 0 : steps.length - 1,
    targetItemAddr: doc.docType === 'item' ? doc.addr : null,
    targetName: doc.name
  };
  $('searchDropdown').classList.add('hidden');
  setEditMode(false);
  await openNode(steps[state.route.stepIndex]);
}

async function stepRoute(delta) {
  if (!state.route) return;
  const nextIdx = state.route.stepIndex + delta;
  if (nextIdx < 0 || nextIdx >= state.route.steps.length) return;
  state.route.stepIndex = nextIdx;
  await openNode(state.route.steps[nextIdx]);
}

function exitRoute() {
  state.route = null;
  $('routeBar').classList.add('hidden');
  if (state.currentNodeAddr) {
    const n = engine.getNode(state.currentNodeAddr);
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
  const { steps, stepIndex, targetName } = state.route;
  $('routeTargetName').textContent = targetName;
  const arrived = stepIndex === steps.length - 1;
  $('routeStepLabel').textContent = arrived
    ? `Arrived (Step ${stepIndex + 1}/${steps.length})`
    : `Step ${stepIndex + 1} of ${steps.length} — Follow pulsing area or press Forward`;

  const trail = $('routeTrail');
  trail.innerHTML = '';
  steps.forEach((sAddr, i) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'trail-step' + (i === stepIndex ? ' active' : '');
    const nm = engine.getNode(sAddr)?.name || sAddr;
    chip.textContent = nm + (state.showAddresses ? ` (${sAddr})` : '');
    chip.onclick = () => {
      state.route.stepIndex = i;
      openNode(sAddr);
    };
    trail.appendChild(chip);
  });

  $('routeBackBtn').disabled = stepIndex <= 0;
  $('routeFwdBtn').disabled = stepIndex >= steps.length - 1;
}

/* ---------- Inventory List & Custom Key-Value Form ---------- */
async function loadNodeItems(nodeAddr) {
  state.currentItems = await engine.db.getItemsByNode(nodeAddr);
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
      return (it.fields || []).some((f) => f.k.toLowerCase().includes(q) || f.v.toLowerCase().includes(q));
    });
  }
  $('localCount').textContent = `${state.filteredItems.length.toLocaleString()}`;
  renderItemsList();
}

function renderItemsList() {
  const list = $('itemsList');
  list.innerHTML = '';

  const node = state.currentNodeAddr ? engine.getNode(state.currentNodeAddr) : null;
  const mappedItemAddrs = new Set(
    (node?.hotspots || []).filter((h) => h.kind === 'item').map((h) => h.targetItemAddr)
  );

  const targetAddr = state.route?.targetItemAddr || null;
  let itemsToShow = state.filteredItems.slice(0, state.renderLimit);

  if (targetAddr && !itemsToShow.some((i) => i.addr === targetAddr)) {
    const found = state.filteredItems.find((i) => i.addr === targetAddr);
    if (found) itemsToShow = [found, ...itemsToShow];
  }

  if (!itemsToShow.length) {
    list.innerHTML = `<div class="muted small" style="padding:16px;text-align:center;">No items in this location yet. Click "+ Add Item" or drag a Direct Item area on the photo in Edit Map mode.</div>`;
    $('loadMoreWrap').classList.add('hidden');
    return;
  }

  let highlightedEl = null;
  for (const it of itemsToShow) {
    const card = document.createElement('div');
    card.className = 'item-card' + (it.addr === targetAddr ? ' highlight-item' : '');
    card.onclick = () => openItemDetailModal(it);

    const head = document.createElement('div');
    head.className = 'item-card-head';
    head.innerHTML = `
      <span class="item-name">${escapeHtml(it.name)}</span>
      <div style="display:flex;gap:4px;align-items:center;">
        ${mappedItemAddrs.has(it.addr) ? `<span class="mapped-tag" title="Marked on photo">On Map</span>` : ''}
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
  $('itemModalTitle').textContent = existingItem ? 'Edit Lab Item' : 'Add Lab Item';
  $('itemName').value = existingItem ? existingItem.name : '';
  $('itemCategory').value = existingItem ? existingItem.category : 'Culture';
  $('deleteItemBtn').classList.toggle('hidden', !existingItem);

  const rowsWrap = $('kvRows');
  rowsWrap.innerHTML = '';
  const fields = existingItem?.fields?.length ? existingItem.fields : [{ k: '', v: '' }];
  fields.forEach((f) => addKvRowToContainer(rowsWrap, f.k, f.v));

  $('itemModal').classList.remove('hidden');
  $('itemName').focus();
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
      dd.innerHTML += `<div class="search-row"><span class="muted small">No items matched "${escapeHtml(q)}".</span></div>`;
    } else {
      for (const doc of results) {
        const row = document.createElement('div');
        row.className = 'search-row';
        const isLoc = doc.docType === 'node';
        const pathLabel = engine.getPathLabel(doc.nodeAddr);
        const tagClass = isLoc ? 'loc-tag' : 'cat-tag';
        const icon = isLoc ? '📍 ' : '';
        row.innerHTML = `
          <div class="search-row-main">
            <div class="search-row-title">
              <span>${icon}${escapeHtml(doc.name)}</span>
              <span class="${tagClass}">${escapeHtml(doc.category)}</span>
            </div>
            <div class="search-row-sub">${escapeHtml(pathLabel)}${state.showAddresses ? ` [${doc.addr}]` : ''}</div>
            ${doc.preview ? `<div class="search-row-sub">${escapeHtml(doc.preview)}</div>` : ''}
          </div>
          <div class="search-row-btns">
            ${doc.nodeAddr !== '1' ? `<button type="button" class="btn btn-primary btn-sm start-route-btn" title="Start from root and step forward">Start Route</button>` : ''}
            <button type="button" class="btn btn-ghost btn-sm jump-btn" title="Open directly">${doc.nodeAddr === '1' ? 'Open' : 'Jump'}</button>
          </div>
        `;
        const routeBtn = row.querySelector('.start-route-btn');
        if (routeBtn) routeBtn.onclick = () => startGuidedRoute(doc, true);
        row.querySelector('.jump-btn').onclick = () => {
          if (isLoc) {
            $('searchDropdown').classList.add('hidden');
            exitRoute();
            openNode(doc.nodeAddr);
          } else {
            startGuidedRoute(doc, false);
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
  const wrapper = $('imageWrapper');
  const preview = $('drawPreview');
  let startX = 0, startY = 0, drawing = false;

  const getRelPct = (e) => {
    const rect = wrapper.getBoundingClientRect();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    return {
      x: Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100)),
      y: Math.max(0, Math.min(100, ((clientY - rect.top) / rect.height) * 100))
    };
  };

  const onDown = (e) => {
    if (!state.editMode || e.target.closest('.hotspot')) return;
    e.preventDefault();
    const pt = getRelPct(e);
    startX = pt.x; startY = pt.y;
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
    const x = Math.min(startX, pt.x);
    const y = Math.min(startY, pt.y);
    const w = Math.abs(pt.x - startX);
    const h = Math.abs(pt.y - startY);
    preview.style.left = x + '%';
    preview.style.top = y + '%';
    preview.style.width = w + '%';
    preview.style.height = h + '%';
  };

  const onUp = () => {
    if (!drawing) return;
    drawing = false;
    preview.classList.add('hidden');
    const rect = {
      x: parseFloat(preview.style.left),
      y: parseFloat(preview.style.top),
      w: parseFloat(preview.style.width),
      h: parseFloat(preview.style.height)
    };
    if (rect.w < 1.2 || rect.h < 1.2) return;
    state.pendingRect = rect;
    openHotspotModal(null);
  };

  wrapper.addEventListener('mousedown', onDown);
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
  wrapper.addEventListener('touchstart', onDown, { passive: false });
  window.addEventListener('touchmove', onMove, { passive: false });
  window.addEventListener('touchend', onUp);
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
      const child = engine.getNode(existingHs.targetAddr);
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
      const linkedItem = await engine.getItem(existingHs.targetItemAddr);
      $('hsItemName').value = linkedItem ? linkedItem.name : existingHs.label;
      $('hsItemCategory').value = linkedItem ? linkedItem.category : 'Primer';
      const rows = $('hsKvRows');
      rows.innerHTML = '';
      const fields = linkedItem?.fields?.length ? linkedItem.fields : [{ k: '', v: '' }];
      fields.forEach((f) => addKvRowToContainer(rows, f.k, f.v));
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
    const rows = $('hsKvRows');
    rows.innerHTML = '';
    addKvRowToContainer(rows, '', '');
    $('hsDeleteBtn').classList.add('hidden');
    $('hsOpenInsideBtn').classList.add('hidden');
  }

  $('hotspotModal').classList.remove('hidden');
}

/* ---------- Events ---------- */
function bindEvents() {
  setupHotspotDrawing();

  // Preset HTML JSON Tabs
  document.querySelectorAll('.preset-tab[data-json]').forEach((btn) => {
    btn.onclick = () => loadPresetJsonTab(btn, false);
  });

  // Top Upload JSON button
  $('topUploadJsonBtn').onclick = () => $('jsonFileInput').click();
  $('startImportBtn').onclick = () => $('jsonFileInput').click();
  $('importJsonBtn').onclick = () => $('jsonFileInput').click();

  $('navModeBtn').onclick = () => setEditMode(false);
  $('editModeBtn').onclick = () => setEditMode(true);

  $('toggleAddrBtn').onclick = () => {
    state.showAddresses = !state.showAddresses;
    $('toggleAddrBtn').textContent = state.showAddresses ? 'Addr: Visible' : 'Addr: Hidden';
    if (state.currentNodeAddr) {
      const n = engine.getNode(state.currentNodeAddr);
      renderBreadcrumbs(state.currentNodeAddr);
      renderPanelHeader(n);
      renderHotspots(n);
      renderItemsList();
      renderRouteBar();
    }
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
    const n = engine.getNode(state.currentNodeAddr);
    const next = prompt('Rename location:', n.name);
    if (!next || !next.trim()) return;
    n.name = next.trim();
    await engine.updateNode(n);
    const pAddr = AddrUtil.getParent(n.addr);
    if (pAddr) {
      const parent = engine.getNode(pAddr);
      const hs = parent.hotspots.find((h) => h.kind !== 'item' && h.targetAddr === n.addr);
      if (hs) { hs.label = n.name; await engine.updateNode(parent); }
    }
    openNode(n.addr);
  };
  $('deleteNodeBtn').onclick = async () => {
    if (!confirm('Delete this location, all sub-locations, and all items inside it?')) return;
    const parent = AddrUtil.getParent(state.currentNodeAddr);
    await engine.deleteSubtree(state.currentNodeAddr);
    updateStats();
    exitRoute();
    openNode(parent || '1');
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
        const name = prompt('Name for starting location:', 'Main Lab Building') || 'Main Lab Building';
        await engine.createRoot(name, blob);
        document.querySelectorAll('.preset-tab').forEach((b) => b.classList.remove('active'));
        setActiveSourceBadge('Local Workspace');
        updateStats();
        await openNode('1');
        setEditMode(true);
        showToast('Starting photo added! Drag on the photo to mark locations or direct items.');
      } else {
        const node = engine.getNode(state.currentNodeAddr);
        node.imageId = await engine.saveImageBlob(blob);
        await engine.updateNode(node);
        await renderSceneImage(node);
        showToast('Photo updated.');
      }
    } catch (err) {
      alert('Failed to process image: ' + err.message);
    }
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
      const parent = engine.getNode(state.currentNodeAddr);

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
            const child = engine.getNode(hs.targetAddr);
            if (child) {
              child.name = name;
              if (blob) child.imageId = await engine.saveImageBlob(blob);
              await engine.updateNode(child);
            }
            await engine.updateNode(parent);
          }
        } else if (state.pendingRect) {
          await engine.createChildNodeHotspot(parent.addr, name, state.pendingRect, color, blob);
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
            const updated = await engine.saveItem(
              parent.addr,
              { name: itemName, category: $('hsItemCategory').value, fields },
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
            itemRecord = await engine.getItem(selAddr);
          } else {
            const itemName = $('hsItemName').value.trim();
            if (!itemName) return alert('Please enter an item name.');
            const fields = [];
            $('hsKvRows').querySelectorAll('.kv-row').forEach((r) => {
              const k = r.querySelector('.kv-k').value.trim();
              const v = r.querySelector('.kv-v').value.trim();
              if (k || v) fields.push({ k, v });
            });
            itemRecord = await engine.saveItem(
              parent.addr,
              { name: itemName, category: $('hsItemCategory').value, fields }
            );
          }
          await engine.createItemHotspot(parent.addr, itemRecord, state.pendingRect, color);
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
    const parent = engine.getNode(state.currentNodeAddr);
    const hs = parent.hotspots.find((h) => h.id === state.editingHotspotId);
    $('hotspotModal').classList.add('hidden');
    if (hs && hs.kind !== 'item') openNode(hs.targetAddr);
  };

  $('hsDeleteBtn').onclick = async () => {
    const parent = engine.getNode(state.currentNodeAddr);
    const hs = parent.hotspots.find((h) => h.id === state.editingHotspotId);
    if (!hs) return;
    if (hs.kind === 'item') {
      if (!confirm(`Remove hotspot box for "${hs.label}"? (The item remains in the list unless deleted there.)`)) return;
      parent.hotspots = parent.hotspots.filter((h) => h.id !== hs.id);
      await engine.updateNode(parent);
    } else {
      if (!confirm(`Delete "${hs.label}" and everything inside it?`)) return;
      await engine.deleteSubtree(hs.targetAddr);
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

    await engine.saveItem(
      state.currentNodeAddr,
      { name: $('itemName').value, category: $('itemCategory').value, fields },
      state.editingItemAddr
    );
    $('itemModal').classList.add('hidden');
    updateStats();
    await loadNodeItems(state.currentNodeAddr);
    const n = engine.getNode(state.currentNodeAddr);
    if (n) renderHotspots(n);
    showToast('Item saved.');
  };

  $('deleteItemBtn').onclick = async () => {
    if (!state.editingItemAddr || !confirm('Delete this item?')) return;
    await engine.deleteItem(state.currentNodeAddr, state.editingItemAddr);
    $('itemModal').classList.add('hidden');
    updateStats();
    await loadNodeItems(state.currentNodeAddr);
    const n = engine.getNode(state.currentNodeAddr);
    if (n) renderHotspots(n);
  };

  $('dataMenuBtn').onclick = () => {
    $('dataStatus').textContent = '';
    $('dataModal').classList.remove('hidden');
  };

  $('exportJsonBtn').onclick = async () => {
    try {
      $('dataStatus').textContent = 'Packaging JSON...';
      const json = await engine.exportJSON();
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `labmap-export-${new Date().toISOString().slice(0, 10)}.json`;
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
      await engine.importJSONObject(parsed);
      document.querySelectorAll('.preset-tab').forEach((b) => b.classList.remove('active'));
      setActiveSourceBadge(`Uploaded: ${file.name}`);
      exitRoute();
      setEditMode(false);
      updateStats();
      $('dataModal').classList.add('hidden');
      if (engine.getNode('1')) {
        await openNode('1');
        showToast(`Loaded "${file.name}".`);
      } else {
        showEmptyState();
      }
    } catch (err) {
      alert('Import failed: ' + err.message);
    }
  };

  $('seedScaleBtn').onclick = async () => {
    try {
      $('dataStatus').textContent = 'Generating 10,000 items & indexing...';
      const t0 = performance.now();
      await engine.seedScaleBenchmark(10000);
      const ms = Math.round(performance.now() - t0);
      updateStats();
      if (state.currentNodeAddr) await loadNodeItems(state.currentNodeAddr);
      $('dataStatus').textContent = `Added 10,000 items in ${ms} ms! Try searching in the top bar.`;
    } catch (err) {
      $('dataStatus').textContent = err.message;
    }
  };

  $('clearAllBtn').onclick = async () => {
    if (!confirm('Clear all locations, photos, and items from the current workspace?')) return;
    await engine.db.clearAll();
    await engine.reloadMemory();
    state.currentNodeAddr = null;
    document.querySelectorAll('.preset-tab').forEach((b) => b.classList.remove('active'));
    setActiveSourceBadge('');
    exitRoute();
    updateStats();
    $('dataModal').classList.add('hidden');
    showEmptyState();
  };

  $('loadDemoBtn').onclick = loadBuiltInDemo;

  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.onclick = () => $(btn.dataset.close).classList.add('hidden');
  });
}

/* ---------- Built-in Demo (Works even offline on file://) ---------- */
function makeSchematicBlob(title, subtitle, boxes) {
  const c = document.createElement('canvas');
  c.width = 1000; c.height = 600;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(0, 0, 1000, 600);
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 2;
  for (let x = 0; x < 1000; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, 600); ctx.stroke(); }
  for (let y = 0; y < 600; y += 40) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(1000, y); ctx.stroke(); }

  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 34px system-ui, sans-serif';
  ctx.fillText(title, 40, 62);
  ctx.fillStyle = '#94a3b8';
  ctx.font = '20px system-ui, sans-serif';
  ctx.fillText(subtitle, 40, 96);

  for (const b of boxes) {
    ctx.fillStyle = b.fill;
    ctx.fillRect(b.x, b.y, b.w, b.h);
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 3;
    ctx.strokeRect(b.x, b.y, b.w, b.h);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 20px system-ui, sans-serif';
    ctx.fillText(b.label, b.x + 14, b.y + 38);
  }
  return new Promise((res) => c.toBlob(res, 'image/png'));
}

async function loadBuiltInDemo() {
  try {
    await engine.db.clearAll();
    await engine.reloadMemory();

    const bldgImg = await makeSchematicBlob('Main Bio Building (1)', 'Click a room to enter', [
      { x: 80, y: 150, w: 380, h: 360, fill: '#1d4ed8', label: 'Molecular Bio Room' },
      { x: 540, y: 150, w: 380, h: 360, fill: '#0f766e', label: 'Chemical Store' }
    ]);
    await engine.createRoot('Main Bio Building', bldgImg);

    const molImg = await makeSchematicBlob('Molecular Bio Room (1.1)', 'Click Primer Box A (-20°C)', [
      { x: 100, y: 160, w: 360, h: 340, fill: '#0369a1', label: 'Primer Box A (-20°C)' },
      { x: 540, y: 160, w: 360, h: 340, fill: '#4338ca', label: '-80°C Culture Freezer' }
    ]);
    const { child: mol } = await engine.createChildNodeHotspot('1', 'Molecular Bio Room', { x: 8, y: 25, w: 38, h: 60 }, '#3b82f6', molImg);

    const boxImg = await makeSchematicBlob('Primer Box A (1.1.1)', 'Final Image — Tap any vial directly for details (no extra photo!)', [
      { x: 90, y: 170, w: 230, h: 170, fill: '#065f46', label: 'Vial A1: M13-Fwd' },
      { x: 380, y: 170, w: 230, h: 170, fill: '#065f46', label: 'Vial A2: T7-Rev' },
      { x: 670, y: 170, w: 230, h: 170, fill: '#065f46', label: 'Vial A3: 16S-27F' }
    ]);
    const { child: box } = await engine.createChildNodeHotspot(mol.addr, 'Primer Box A (-20°C)', { x: 10, y: 26.6, w: 36, h: 56.6 }, '#0ea5e9', boxImg);

    const p1 = await engine.saveItem(box.addr, {
      name: 'M13-Fwd Primer',
      category: 'Primer',
      fields: [
        { k: 'Sequence (5′-3′)', v: 'GTAAAACGACGGCCAG' },
        { k: 'Tm (°C)', v: '56.2 °C' },
        { k: 'Conc.', v: '100 µM' },
        { k: 'Box Slot', v: 'A1' }
      ]
    });
    await engine.createItemHotspot(box.addr, p1, { x: 9, y: 28.3, w: 23, h: 28.3 }, '#10b981');

    const p2 = await engine.saveItem(box.addr, {
      name: 'T7-Rev Primer',
      category: 'Primer',
      fields: [
        { k: 'Sequence (5′-3′)', v: 'GCTAGTTATTGCTCAGCGG' },
        { k: 'Tm (°C)', v: '58.4 °C' },
        { k: 'Conc.', v: '100 µM' },
        { k: 'Box Slot', v: 'A2' }
      ]
    });
    await engine.createItemHotspot(box.addr, p2, { x: 38, y: 28.3, w: 23, h: 28.3 }, '#10b981');

    const p3 = await engine.saveItem(box.addr, {
      name: '16S-27F Universal Primer',
      category: 'Primer',
      fields: [
        { k: 'Sequence (5′-3′)', v: 'AGAGTTTGATCMTGGCTCAG' },
        { k: 'Tm (°C)', v: '57.0 °C' },
        { k: 'Conc.', v: '10 µM working' },
        { k: 'Box Slot', v: 'A3' }
      ]
    });
    await engine.createItemHotspot(box.addr, p3, { x: 67, y: 28.3, w: 23, h: 28.3 }, '#10b981');

    document.querySelectorAll('.preset-tab').forEach((b) => b.classList.remove('active'));
    setActiveSourceBadge('Built-in Demo');
    updateStats();
    setEditMode(false);
    await openNode('1');
    showToast('Demo loaded! Search "M13" and click Start Route to step to the pulsing vial.');
  } catch (err) {
    alert('Failed to load demo: ' + err.message);
  }
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(s) {
  return escapeHtml(s);
}
