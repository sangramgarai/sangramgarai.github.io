/* LabMap UI Controller */
const engine = new LabEngine();

const state = {
  currentNodeAddr: null,
  editMode: false,
  showAddresses: false,
  activeObjectUrl: null,
  // Guided Forward/Backward route (only for searched items)
  route: null, // { steps: ["1", "1.2", "1.2.9"], stepIndex: 0, targetItemAddr: "1.2.9.4", targetName: "..." }
  // Current container items pagination
  currentItems: [],
  filteredItems: [],
  renderLimit: 60,
  // Hotspot draw/edit state
  pendingRect: null,
  editingHotspotId: null,
  editingItemAddr: null
};

const $ = (id) => document.getElementById(id);

/* ---------- Initialization ---------- */
(async function boot() {
  await engine.init();
  bindEvents();
  updateStats();
  if (engine.getNode('1')) {
    await openNode('1');
  } else {
    showEmptyState();
  }
})();

function updateStats() {
  $('statsPill').textContent = `${engine.nodes.size.toLocaleString()} locations · ${engine.itemCount.toLocaleString()} items`;
}

function showEmptyState() {
  $('emptyState').classList.remove('hidden');
  $('stageSection').classList.add('hidden');
  $('inventoryPanel').classList.add('hidden');
  $('breadcrumbBar').classList.add('hidden');
  exitRoute();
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
  renderHotspots(node);
  await loadNodeItems(addr);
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

  // Determine if a hotspot is the next step in an active guided route
  let nextRouteAddr = null;
  if (state.route && state.route.steps[state.route.stepIndex] === node.addr) {
    nextRouteAddr = state.route.steps[state.route.stepIndex + 1] || null;
  }

  for (const hs of node.hotspots) {
    const el = document.createElement('div');
    el.className = 'hotspot';
    if (nextRouteAddr && hs.targetAddr === nextRouteAddr) {
      el.classList.add('route-target');
    }
    el.style.left = hs.x + '%';
    el.style.top = hs.y + '%';
    el.style.width = hs.w + '%';
    el.style.height = hs.h + '%';
    el.style.setProperty('--hs-color', hs.color || '#3b82f6');

    const lbl = document.createElement('div');
    lbl.className = 'hotspot-label';
    const targetNode = engine.getNode(hs.targetAddr);
    const title = targetNode ? targetNode.name : hs.label;
    lbl.textContent =
      (nextRouteAddr === hs.targetAddr ? '→ NEXT: ' : '') +
      title +
      (state.showAddresses ? ` [${hs.targetAddr}]` : '');
    el.appendChild(lbl);

    el.addEventListener('click', (e) => {
      e.stopPropagation();
      if (state.editMode) {
        openHotspotModal(hs);
      } else {
        // If clicking the highlighted route target, advance the route index cleanly
        if (state.route && nextRouteAddr === hs.targetAddr) {
          state.route.stepIndex++;
        }
        openNode(hs.targetAddr);
      }
    });

    layer.appendChild(el);
  }
}

/* ---------- Guided Forward / Backward Route (Searchable Items Only) ---------- */
async function startGuidedRoute(itemDoc, startAtRoot = true) {
  const steps = AddrUtil.getPathSteps(itemDoc.nodeAddr);
  state.route = {
    steps,
    stepIndex: startAtRoot ? 0 : steps.length - 1,
    targetItemAddr: itemDoc.addr,
    targetName: itemDoc.name
  };
  $('searchDropdown').classList.add('hidden');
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

  const targetAddr = state.route?.targetItemAddr || null;
  let itemsToShow = state.filteredItems.slice(0, state.renderLimit);

  // Ensure guided target item is always visible at the top if in this node
  if (targetAddr && !itemsToShow.some((i) => i.addr === targetAddr)) {
    const found = state.filteredItems.find((i) => i.addr === targetAddr);
    if (found) itemsToShow = [found, ...itemsToShow];
  }

  if (!itemsToShow.length) {
    list.innerHTML = `<div class="muted small" style="padding:16px;text-align:center;">No items stored in this location yet. Click "+ Add Item".</div>`;
    $('loadMoreWrap').classList.add('hidden');
    return;
  }

  let highlightedEl = null;
  for (const it of itemsToShow) {
    const card = document.createElement('div');
    card.className = 'item-card' + (it.addr === targetAddr ? ' highlight-item' : '');
    card.onclick = () => openItemModal(it);

    const head = document.createElement('div');
    head.className = 'item-card-head';
    head.innerHTML = `
      <span class="item-name">${escapeHtml(it.name)}</span>
      <span class="cat-tag">${escapeHtml(it.category || 'Item')}</span>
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

/* Custom Key-Value Form Modal */
function openItemModal(existingItem = null) {
  state.editingItemAddr = existingItem ? existingItem.addr : null;
  $('itemModalTitle').textContent = existingItem ? 'Edit Lab Item' : 'Add Lab Item';
  $('itemName').value = existingItem ? existingItem.name : '';
  $('itemCategory').value = existingItem ? existingItem.category : 'Culture';
  $('deleteItemBtn').classList.toggle('hidden', !existingItem);

  const rowsWrap = $('kvRows');
  rowsWrap.innerHTML = '';
  const fields = existingItem?.fields?.length
    ? existingItem.fields
    : [{ k: '', v: '' }];
  fields.forEach((f) => addKvRow(f.k, f.v));

  $('itemModal').classList.remove('hidden');
  $('itemName').focus();
}

function addKvRow(k = '', v = '') {
  const row = document.createElement('div');
  row.className = 'kv-row';
  row.innerHTML = `
    <input type="text" class="kv-k" placeholder="Key (e.g. Strain, CAS, Temp)" value="${escapeAttr(k)}" />
    <input type="text" class="kv-v" placeholder="Value (e.g. DH5a, -80°C)" value="${escapeAttr(v)}" />
    <button type="button" class="icon-btn" title="Remove field">✕</button>
  `;
  row.querySelector('button').onclick = () => row.remove();
  $('kvRows').appendChild(row);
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
      dd.innerHTML += `<div class="search-row"><span class="muted small">No cultures or chemicals matched "${escapeHtml(q)}".</span></div>`;
    } else {
      for (const doc of results) {
        const row = document.createElement('div');
        row.className = 'search-row';
        const pathLabel = engine.getPathLabel(doc.nodeAddr);
        row.innerHTML = `
          <div class="search-row-main">
            <div class="search-row-title">${escapeHtml(doc.name)} <span class="cat-tag">${escapeHtml(doc.category)}</span></div>
            <div class="search-row-sub">${escapeHtml(pathLabel)}${state.showAddresses ? ` [${doc.addr}]` : ''}</div>
            ${doc.preview ? `<div class="search-row-sub">${escapeHtml(doc.preview)}</div>` : ''}
          </div>
          <div class="search-row-btns">
            <button class="btn btn-primary btn-sm start-route-btn" title="Start from root and step forward">Start Route</button>
            <button class="btn btn-ghost btn-sm jump-btn" title="Open container directly">Jump</button>
          </div>
        `;
        row.querySelector('.start-route-btn').onclick = () => startGuidedRoute(doc, true);
        row.querySelector('.jump-btn').onclick = () => startGuidedRoute(doc, false);
        dd.appendChild(row);
      }
    }
    dd.classList.remove('hidden');
  }, 60);
}

/* ---------- Hotspot Drawing & Editing ---------- */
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
    if (rect.w < 1.5 || rect.h < 1.5) return; // ignore accidental clicks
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

function openHotspotModal(existingHs) {
  state.editingHotspotId = existingHs ? existingHs.id : null;
  $('hotspotModalTitle').textContent = existingHs ? 'Edit Hotspot' : 'New Sub-Location Hotspot';
  $('hsPhotoInput').value = '';

  if (existingHs) {
    const child = engine.getNode(existingHs.targetAddr);
    $('hsName').value = child ? child.name : existingHs.label;
    $('hsColor').value = existingHs.color || '#3b82f6';
    $('hsPhotoStatus').textContent = child?.imageId ? 'Photo already attached (choose a file to replace).' : 'No photo attached yet.';
    $('hsDeleteBtn').classList.remove('hidden');
    $('hsOpenInsideBtn').classList.remove('hidden');
  } else {
    $('hsName').value = '';
    $('hsColor').value = '#3b82f6';
    $('hsPhotoStatus').textContent = '';
    $('hsDeleteBtn').classList.add('hidden');
    $('hsOpenInsideBtn').classList.add('hidden');
  }
  $('hotspotModal').classList.remove('hidden');
  $('hsName').focus();
}

/* ---------- Events ---------- */
function bindEvents() {
  setupHotspotDrawing();

  // Mode toggle
  $('modeToggleBtn').onclick = () => {
    state.editMode = !state.editMode;
    $('modeToggleBtn').textContent = state.editMode ? 'Mode: Edit' : 'Mode: Navigate';
    $('modeToggleBtn').classList.toggle('btn-primary', state.editMode);
    $('modeToggleBtn').classList.toggle('btn-secondary', !state.editMode);
    $('editHint').classList.toggle('hidden', !state.editMode);
  };

  // Address visibility toggle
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

  // Search
  $('globalSearch').addEventListener('input', handleGlobalSearch);
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.search-wrap')) $('searchDropdown').classList.add('hidden');
  });

  // Route controls
  $('routeBackBtn').onclick = () => stepRoute(-1);
  $('routeFwdBtn').onclick = () => stepRoute(1);
  $('routeExitBtn').onclick = exitRoute;

  // Keyboard shortcuts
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

  // Node actions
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
    // Also sync parent hotspot label
    const pAddr = AddrUtil.getParent(n.addr);
    if (pAddr) {
      const parent = engine.getNode(pAddr);
      const hs = parent.hotspots.find((h) => h.targetAddr === n.addr);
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

  // Photo uploads (Root or Replace current node photo)
  let photoUploadMode = 'root';
  $('startUploadBtn').onclick = () => { photoUploadMode = 'root'; $('photoFileInput').click(); };
  $('replaceImgBtn').onclick = () => { photoUploadMode = 'replace'; $('photoFileInput').click(); };
  $('uploadNodePhotoBtn').onclick = () => { photoUploadMode = 'replace'; $('photoFileInput').click(); };

  $('photoFileInput').onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const blob = await compressImageFile(file);
    if (photoUploadMode === 'root') {
      const name = prompt('Name for starting location:', 'Main Lab Building') || 'Main Lab Building';
      await engine.createRoot(name, blob);
      updateStats();
      await openNode('1');
    } else {
      const node = engine.getNode(state.currentNodeAddr);
      node.imageId = await engine.saveImageBlob(blob);
      await engine.updateNode(node);
      await renderSceneImage(node);
    }
  };

  // Hotspot form submit
  $('hotspotForm').onsubmit = async (e) => {
    e.preventDefault();
    const name = $('hsName').value.trim();
    const color = $('hsColor').value;
    const file = $('hsPhotoInput').files[0];
    const blob = file ? await compressImageFile(file) : null;
    const parent = engine.getNode(state.currentNodeAddr);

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
      await engine.createChildNode(parent.addr, name, state.pendingRect, color, blob);
      state.pendingRect = null;
    }

    $('hotspotModal').classList.add('hidden');
    updateStats();
    renderHotspots(parent);
  };

  $('hsOpenInsideBtn').onclick = () => {
    const parent = engine.getNode(state.currentNodeAddr);
    const hs = parent.hotspots.find((h) => h.id === state.editingHotspotId);
    $('hotspotModal').classList.add('hidden');
    if (hs) openNode(hs.targetAddr);
  };

  $('hsDeleteBtn').onclick = async () => {
    const parent = engine.getNode(state.currentNodeAddr);
    const hs = parent.hotspots.find((h) => h.id === state.editingHotspotId);
    if (!hs || !confirm(`Delete "${hs.label}" and everything inside it?`)) return;
    await engine.deleteSubtree(hs.targetAddr);
    $('hotspotModal').classList.add('hidden');
    updateStats();
    renderHotspots(parent);
  };

  // Items panel & Form
  $('addItemBtn').onclick = () => openItemModal(null);
  $('localFilter').addEventListener('input', applyLocalFilter);
  $('loadMoreBtn').onclick = () => { state.renderLimit += 60; renderItemsList(); };
  $('addKvRowBtn').onclick = () => addKvRow('', '');

  document.querySelectorAll('.chip[data-preset]').forEach((btn) => {
    btn.onclick = () => {
      const keys = btn.dataset.preset === 'culture'
        ? ['Strain', 'Media', 'Passage', 'Storage Temp', 'Resistance']
        : ['CAS Number', 'Concentration', 'Volume', 'Hazard', 'Expiry'];
      keys.forEach((k) => addKvRow(k, ''));
    };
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
  };

  $('deleteItemBtn').onclick = async () => {
    if (!state.editingItemAddr || !confirm('Delete this item?')) return;
    await engine.deleteItem(state.editingItemAddr);
    $('itemModal').classList.add('hidden');
    updateStats();
    await loadNodeItems(state.currentNodeAddr);
  };

  // Data / JSON / Demo
  $('dataMenuBtn').onclick = () => {
    $('dataStatus').textContent = '';
    $('dataModal').classList.remove('hidden');
  };
  $('startImportBtn').onclick = () => $('jsonFileInput').click();
  $('importJsonBtn').onclick = () => $('jsonFileInput').click();

  $('exportJsonBtn').onclick = async () => {
    $('dataStatus').textContent = 'Packaging JSON...';
    const json = await engine.exportJSON();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `labmap-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    $('dataStatus').textContent = 'Export complete!';
  };

  $('jsonFileInput').onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      await engine.importJSON(text);
      updateStats();
      $('dataModal').classList.add('hidden');
      if (engine.getNode('1')) await openNode('1');
      else showEmptyState();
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
    if (!confirm('Permanently wipe all locations, photos, and items from this browser?')) return;
    await engine.db.clearAll();
    await engine.init();
    updateStats();
    $('dataModal').classList.add('hidden');
    showEmptyState();
  };

  $('loadDemoBtn').onclick = loadDemoLab;

  // Close modal buttons
  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.onclick = () => $(btn.dataset.close).classList.add('hidden');
  });
}

/* ---------- Built-in Demo Lab (Canvas-generated schematics so it works offline) ---------- */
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
  ctx.font = 'bold 34px system-ui';
  ctx.fillText(title, 40, 62);
  ctx.fillStyle = '#94a3b8';
  ctx.font = '20px system-ui';
  ctx.fillText(subtitle, 40, 96);

  for (const b of boxes) {
    ctx.fillStyle = b.fill;
    ctx.fillRect(b.x, b.y, b.w, b.h);
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 3;
    ctx.strokeRect(b.x, b.y, b.w, b.h);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 22px system-ui';
    ctx.fillText(b.label, b.x + 18, b.y + 42);
  }
  return new Promise((res) => c.toBlob(res, 'image/webp', 0.9));
}

async function loadDemoLab() {
  await engine.db.clearAll();
  await engine.init();

  const bldgImg = await makeSchematicBlob('Life Sciences Building (1)', 'Click a room hotspot to enter', [
    { x: 80, y: 150, w: 380, h: 360, fill: '#1d4ed8', label: 'Microbiology Room' },
    { x: 540, y: 150, w: 380, h: 360, fill: '#0f766e', label: 'Chemical Store Room' }
  ]);
  await engine.createRoot('Life Sciences Building', bldgImg);

  const microImg = await makeSchematicBlob('Microbiology Room (1.1)', 'Select a freezer or incubator', [
    { x: 90, y: 160, w: 360, h: 340, fill: '#0369a1', label: '-80°C Ultra-Low Freezer' },
    { x: 530, y: 160, w: 360, h: 340, fill: '#4338ca', label: '37°C Culture Incubator' }
  ]);
  const { child: micro } = await engine.createChildNode('1', 'Microbiology Room', { x: 8, y: 25, w: 38, h: 60 }, '#3b82f6', microImg);

  const chemRoomImg = await makeSchematicBlob('Chemical Store Room (1.2)', 'Select a cabinet', [
    { x: 120, y: 160, w: 760, h: 340, fill: '#b45309', label: 'Flammables Cabinet A' }
  ]);
  const { child: chemRoom } = await engine.createChildNode('1', 'Chemical Store Room', { x: 54, y: 25, w: 38, h: 60 }, '#14b8a6', chemRoomImg);

  const freezerImg = await makeSchematicBlob('-80°C Freezer (1.1.1)', 'Rack 1 — Glycerol Stocks', [
    { x: 100, y: 160, w: 800, h: 340, fill: '#0c4a6e', label: 'Cryo Box A1 (Vials stored here)' }
  ]);
  const { child: freezer } = await engine.createChildNode(micro.addr, '-80°C Freezer', { x: 9, y: 26.6, w: 36, h: 56.6 }, '#0ea5e9', freezerImg);

  const { child: cab } = await engine.createChildNode(chemRoom.addr, 'Flammables Cabinet A', { x: 12, y: 26.6, w: 76, h: 56.6 }, '#f59e0b', null);

  await engine.saveItem(freezer.addr, {
    name: 'E. coli DH5α (pUC19)',
    category: 'Culture',
    fields: [
      { k: 'Media', v: 'LB + Ampicillin' },
      { k: 'Passage', v: 'P3' },
      { k: 'Temp', v: '-80°C' },
      { k: 'Slot', v: 'Box A1 / B4' }
    ]
  });
  await engine.saveItem(freezer.addr, {
    name: 'S. cerevisiae BY4741',
    category: 'Culture',
    fields: [
      { k: 'Media', v: 'YPD + 15% Glycerol' },
      { k: 'Temp', v: '-80°C' },
      { k: 'Slot', v: 'Box A1 / C2' }
    ]
  });
  await engine.saveItem(cab.addr, {
    name: 'Ethanol 99.9% (Absolute)',
    category: 'Chemical',
    fields: [
      { k: 'CAS', v: '64-17-5' },
      { k: 'Volume', v: '2.5 L' },
      { k: 'Hazard', v: 'Flammable' },
      { k: 'Expiry', v: '2028-09' }
    ]
  });

  updateStats();
  await openNode('1');
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(s) {
  return escapeHtml(s);
}