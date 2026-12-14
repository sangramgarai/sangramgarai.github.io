/**
 * app.js — Hardened ES Module Controller for LabGPS
 * Zero innerHTML with dynamic data (DOM-XSS safe), strict import validation,
 * native ES Module Web Worker, Virtual Scrolling, and Guided Navigation ("Lab GPS").
 */
import * as LabDB from './db.js';

// ---- Safe DOM Helper ----
function makeEl(tag, { className, text, title, type, attrs } = {}) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  if (title !== undefined) node.title = String(title);
  if (type !== undefined) node.type = type;
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, String(v));
    }
  }
  return node;
}

// ---- Reusable Virtual Scroller ----
class VirtualList {
  constructor({ viewport, spacer, content, itemHeight, renderRow }) {
    this.viewport = viewport;
    this.spacer = spacer;
    this.content = content;
    this.itemHeight = itemHeight;
    this.renderRow = renderRow;
    this.items = [];
    this.overscan = 6;
    this.rafId = null;

    this.viewport.addEventListener('scroll', () => {
      if (!this.rafId) {
        this.rafId = requestAnimationFrame(() => {
          this.rafId = null;
          this.render();
        });
      }
    });
  }

  setItems(items) {
    this.items = items || [];
    this.spacer.style.height = `${this.items.length * this.itemHeight}px`;
    this.render();
  }

  scrollToIndex(index) {
    if (index < 0 || index >= this.items.length) return;
    this.viewport.scrollTop = Math.max(0, index * this.itemHeight - this.itemHeight);
    this.render();
  }

  render() {
    const scrollTop = this.viewport.scrollTop;
    const viewHeight = this.viewport.clientHeight || 400;
    const start = Math.max(0, Math.floor(scrollTop / this.itemHeight) - this.overscan);
    const end = Math.min(
      this.items.length,
      Math.ceil((scrollTop + viewHeight) / this.itemHeight) + this.overscan
    );

    this.content.style.transform = `translateY(${start * this.itemHeight}px)`;
    const frag = document.createDocumentFragment();
    for (let i = start; i < end; i++) {
      frag.appendChild(this.renderRow(this.items[i], i));
    }
    this.content.replaceChildren(frag);
  }
}

// ---- Application State ----
const state = {
  nodesMap: new Map(),
  nodesByParent: new Map(),
  pathCodeMap: new Map(),
  expandedTreeNodes: new Set(),
  templates: [],
  knownKeys: new Set(),

  currentNodeId: null,
  currentItems: [],
  filteredItems: [],
  highlightedItemUid: null,
  currentObjectUrl: null,

  mode: 'navigate',
  historyStack: [],
  historyIndex: -1,

  guide: {
    active: false,
    chain: [],
    stepIndex: 0,
    targetNodeId: null,
    targetItemUid: null,
    targetLabel: ''
  },

  viewport: {
    scale: 1,
    tx: 0,
    ty: 0,
    isPanning: false,
    panStartX: 0,
    panStartY: 0
  },

  drawing: {
    active: false,
    startX: 0,
    startY: 0,
    previewEl: null
  },

  editingItemUid: null,
  searchRequestId: 0,
  totalIndexed: 0
};

const $ = (id) => document.getElementById(id);
const el = {
  leftSidebar: $('leftSidebar'),
  rightDrawer: $('rightDrawer'),
  toggleLeftBtn: $('toggleLeftBtn'),
  toggleRightBtn: $('toggleRightBtn'),
  histBackBtn: $('histBackBtn'),
  histFwdBtn: $('histFwdBtn'),
  breadcrumbBar: $('breadcrumbBar'),
  modeNavBtn: $('modeNavBtn'),
  modeEditBtn: $('modeEditBtn'),
  settingsBtn: $('settingsBtn'),

  searchInput: $('searchInput'),
  clearSearchBtn: $('clearSearchBtn'),
  searchStats: $('searchStats'),
  searchResultsWrap: $('searchResultsWrap'),
  searchResultsViewport: $('searchResultsViewport'),
  searchResultsSpacer: $('searchResultsSpacer'),
  searchResultsList: $('searchResultsList'),

  addRootBtn: $('addRootBtn'),
  treeContainer: $('treeContainer'),

  guideBar: $('guideBar'),
  guideTargetLabel: $('guideTargetLabel'),
  guidePrevBtn: $('guidePrevBtn'),
  guideSteps: $('guideSteps'),
  guideNextBtn: $('guideNextBtn'),
  guideCloseBtn: $('guideCloseBtn'),

  zoomOutBtn: $('zoomOutBtn'),
  zoomInBtn: $('zoomInBtn'),
  zoomResetBtn: $('zoomResetBtn'),
  zoomLabel: $('zoomLabel'),
  editHint: $('editHint'),

  canvasViewport: $('canvasViewport'),
  canvasEmpty: $('canvasEmpty'),
  emptyTitle: $('emptyTitle'),
  emptySubtitle: $('emptySubtitle'),
  emptyCreateRootBtn: $('emptyCreateRootBtn'),
  emptyUploadLabel: $('emptyUploadLabel'),
  emptyImageInput: $('emptyImageInput'),
  canvasStage: $('canvasStage'),
  sceneImage: $('sceneImage'),
  hotspotLayer: $('hotspotLayer'),

  noNodeSelected: $('noNodeSelected'),
  nodeActiveWrap: $('nodeActiveWrap'),
  nodePathBadge: $('nodePathBadge'),
  nodeNameInput: $('nodeNameInput'),
  nodeTypeSelect: $('nodeTypeSelect'),
  nodeParentSelect: $('nodeParentSelect'),
  saveNodeBtn: $('saveNodeBtn'),
  nodeImageInput: $('nodeImageInput'),
  removeImageBtn: $('removeImageBtn'),
  deleteNodeBtn: $('deleteNodeBtn'),

  itemCountBadge: $('itemCountBadge'),
  addItemBtn: $('addItemBtn'),
  nodeItemFilter: $('nodeItemFilter'),
  itemListViewport: $('itemListViewport'),
  itemListSpacer: $('itemListSpacer'),
  itemListContent: $('itemListContent'),

  itemModal: $('itemModal'),
  itemModalTitle: $('itemModalTitle'),
  closeItemModalBtn: $('closeItemModalBtn'),
  cancelItemModalBtn: $('cancelItemModalBtn'),
  itemForm: $('itemForm'),
  itemNameInput: $('itemNameInput'),
  itemCategorySelect: $('itemCategorySelect'),
  saveTemplateBtn: $('saveTemplateBtn'),
  addKvRowBtn: $('addKvRowBtn'),
  kvRowsContainer: $('kvRowsContainer'),
  knownKeysDatalist: $('knownKeysDatalist'),

  settingsModal: $('settingsModal'),
  closeSettingsModalBtn: $('closeSettingsModalBtn'),
  exportJsonBtn: $('exportJsonBtn'),
  importJsonInput: $('importJsonInput'),
  exportFullBtn: $('exportFullBtn'),
  importFullInput: $('importFullInput'),
  backupProgress: $('backupProgress'),
  seed10kBtn: $('seed10kBtn'),
  clearAllDataBtn: $('clearAllDataBtn'),
  seedStatus: $('seedStatus'),

  toastContainer: $('toastContainer')
};

function showToast(message) {
  const div = makeEl('div', { className: 'toast', text: message });
  el.toastContainer.appendChild(div);
  setTimeout(() => div.remove(), 3200);
}

function debounce(fn, wait = 75) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), wait);
  };
}

function comparePathCodes(a, b) {
  const pa = String(a || '').split('.').map(Number);
  const pb = String(b || '').split('.').map(Number);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

// ---- Dedicated Module Web Worker ----
const searchWorker = new Worker(new URL('./search-worker.js', import.meta.url), {
  type: 'module'
});

searchWorker.addEventListener('message', (e) => {
  const msg = e.data;
  if (!msg || typeof msg.type !== 'string') return;
  if (msg.type === 'INDEX_READY') {
    state.totalIndexed = msg.count;
    el.searchStats.textContent = `Indexed ${msg.count.toLocaleString()} records in ${msg.ms}ms`;
  } else if (msg.type === 'SEARCH_RESULTS') {
    if (msg.requestId !== state.searchRequestId) return;
    el.searchStats.textContent = `${msg.total.toLocaleString()} matches (${msg.ms}ms)`;
    el.searchResultsWrap.classList.remove('hidden');
    searchVirtualList.setItems(msg.results);
  }
});

// ---- Virtual Lists (100% safe DOM construction) ----
const searchVirtualList = new VirtualList({
  viewport: el.searchResultsViewport,
  spacer: el.searchResultsSpacer,
  content: el.searchResultsList,
  itemHeight: 72,
  renderRow: (doc) => {
    const row = makeEl('div', { className: 'search-result-row' });

    const top = makeEl('div', { className: 'sr-top' });
    top.append(
      makeEl('span', { className: 'sr-title', text: doc.name, title: doc.name }),
      makeEl('span', { className: 'path-badge', text: doc.pathCode })
    );

    const bottom = makeEl('div', { className: 'sr-bottom' });
    const actions = makeEl('div', { className: 'sr-actions' });

    const guideBtn = makeEl('button', { className: 'btn btn-xs btn-primary', text: 'Guide Me', type: 'button' });
    guideBtn.addEventListener('click', () => {
      startGuidedNavigation(doc);
      el.leftSidebar.classList.remove('open');
    });

    const jumpBtn = makeEl('button', { className: 'btn btn-xs', text: 'Jump', type: 'button' });
    jumpBtn.addEventListener('click', () => {
      stopGuidedNavigation();
      jumpToTarget(doc.nodeId, doc.docType === 'item' ? doc.uid : null);
      el.leftSidebar.classList.remove('open');
    });

    actions.append(guideBtn, jumpBtn);
    bottom.append(
      makeEl('span', { className: 'sr-meta', text: doc.preview, title: doc.preview }),
      actions
    );

    row.append(top, bottom);
    return row;
  }
});

const itemVirtualList = new VirtualList({
  viewport: el.itemListViewport,
  spacer: el.itemListSpacer,
  content: el.itemListContent,
  itemHeight: 92,
  renderRow: (item) => {
    const card = makeEl('div', { className: 'item-card' });
    if (item.uid === state.highlightedItemUid) {
      card.classList.add('highlight-target');
    }

    const preview = (item.fields || []).map((f) => `${f.key}: ${f.value}`).join(' • ');

    const top = makeEl('div', { className: 'item-card-top' });
    top.append(
      makeEl('span', { className: 'item-name', text: item.name, title: item.name }),
      makeEl('span', { className: 'item-cat', text: item.category || 'General' })
    );

    const previewEl = makeEl('div', {
      className: 'item-fields-preview',
      text: preview || 'No custom fields',
      title: preview
    });

    const actionsRow = makeEl('div', { className: 'item-card-actions' });
    const btnGroup = makeEl('div', { className: 'item-btn-group' });

    const editBtn = makeEl('button', { className: 'btn btn-xs', text: 'Edit', type: 'button' });
    editBtn.addEventListener('click', () => openItemModal(item));

    const dupBtn = makeEl('button', { className: 'btn btn-xs', text: 'Dup', title: 'Duplicate item', type: 'button' });
    dupBtn.addEventListener('click', () => duplicateItem(item));

    const delBtn = makeEl('button', { className: 'btn btn-xs btn-danger', text: '×', title: 'Delete item', type: 'button' });
    delBtn.addEventListener('click', () => deleteItem(item));

    btnGroup.append(editBtn, dupBtn, delBtn);
    actionsRow.append(
      makeEl('span', { className: 'path-badge', text: item.pathCode }),
      btnGroup
    );

    card.append(top, previewEl, actionsRow);
    return card;
  }
});

// ---- Data Loading & Index Hydration ----
async function loadAllData() {
  await LabDB.open();
  const [nodes, items, templates] = await Promise.all([
    LabDB.getAllNodes(),
    LabDB.getAllItems(),
    LabDB.getAllTemplates()
  ]);

  state.templates = templates;
  rebuildNodeMaps(nodes);

  state.knownKeys.clear();
  for (const tpl of templates) {
    for (const k of tpl.defaultKeys || []) state.knownKeys.add(k);
  }
  for (const it of items) {
    for (const f of it.fields || []) {
      if (f.key) state.knownKeys.add(f.key);
    }
  }
  refreshKnownKeysDatalist();

  searchWorker.postMessage({ type: 'INIT_INDEX', nodes, items });
  renderTree();

  if (state.currentNodeId && state.nodesMap.has(state.currentNodeId)) {
    await selectNode(state.currentNodeId, { pushHistory: false });
  } else {
    const roots = state.nodesByParent.get(null) || [];
    if (roots.length > 0) {
      await selectNode(roots[0].uid, { pushHistory: true });
    } else {
      state.currentNodeId = null;
      await renderCurrentScene();
      renderRightDrawer();
      renderBreadcrumbs();
    }
  }
}

function rebuildNodeMaps(nodes) {
  state.nodesMap.clear();
  state.nodesByParent.clear();
  state.pathCodeMap.clear();

  for (const n of nodes) {
    state.nodesMap.set(n.uid, n);
    state.pathCodeMap.set(n.pathCode, n);
    const p = n.parentId || null;
    if (!state.nodesByParent.has(p)) state.nodesByParent.set(p, []);
    state.nodesByParent.get(p).push(n);
  }

  for (const list of state.nodesByParent.values()) {
    list.sort((a, b) => comparePathCodes(a.pathCode, b.pathCode));
  }
}

function refreshKnownKeysDatalist() {
  const frag = document.createDocumentFragment();
  for (const k of Array.from(state.knownKeys).sort()) {
    const opt = document.createElement('option');
    opt.value = k;
    frag.appendChild(opt);
  }
  el.knownKeysDatalist.replaceChildren(frag);
}

// ---- Navigation & History ----
async function selectNode(nodeUid, { pushHistory = true, highlightItemUid = null } = {}) {
  if (!state.nodesMap.has(nodeUid)) return;
  state.currentNodeId = nodeUid;
  state.highlightedItemUid = highlightItemUid;

  let cur = state.nodesMap.get(nodeUid);
  while (cur && cur.parentId) {
    state.expandedTreeNodes.add(cur.parentId);
    cur = state.nodesMap.get(cur.parentId);
  }

  if (pushHistory) {
    if (state.historyStack[state.historyIndex] !== nodeUid) {
      state.historyStack = state.historyStack.slice(0, state.historyIndex + 1);
      state.historyStack.push(nodeUid);
      state.historyIndex = state.historyStack.length - 1;
    }
  }
  updateHistoryButtons();

  await Promise.all([renderCurrentScene(), loadCurrentNodeItems()]);
  renderBreadcrumbs();
  renderTree();
  renderRightDrawer();

  if (highlightItemUid) {
    const idx = state.filteredItems.findIndex((i) => i.uid === highlightItemUid);
    if (idx >= 0) {
      itemVirtualList.scrollToIndex(idx);
      el.rightDrawer.classList.add('open');
    }
  }
}

async function jumpToTarget(nodeId, itemUid = null) {
  await selectNode(nodeId, { pushHistory: true, highlightItemUid: itemUid });
}

function updateHistoryButtons() {
  el.histBackBtn.disabled = state.historyIndex <= 0;
  el.histFwdBtn.disabled = state.historyIndex >= state.historyStack.length - 1;
}

el.histBackBtn.addEventListener('click', () => {
  if (state.historyIndex > 0) {
    state.historyIndex--;
    selectNode(state.historyStack[state.historyIndex], { pushHistory: false });
  }
});

el.histFwdBtn.addEventListener('click', () => {
  if (state.historyIndex < state.historyStack.length - 1) {
    state.historyIndex++;
    selectNode(state.historyStack[state.historyIndex], { pushHistory: false });
  }
});

// ---- Guided Navigation ("Lab GPS") ----
function computeAncestorChainFromPathCode(pathCode) {
  const parts = String(pathCode || '').split('.').filter(Boolean);
  const chain = [];
  for (let i = 0; i < parts.length; i++) {
    const prefix = parts.slice(0, i + 1).join('.');
    const node = state.pathCodeMap.get(prefix);
    if (node) chain.push(node.uid);
  }
  return chain;
}

async function startGuidedNavigation(doc) {
  const chain = computeAncestorChainFromPathCode(doc.pathCode);
  if (chain.length === 0) {
    showToast('Could not resolve path chain for this target.');
    return;
  }

  state.guide = {
    active: true,
    chain,
    stepIndex: 0,
    targetNodeId: doc.nodeId,
    targetItemUid: doc.docType === 'item' ? doc.uid : null,
    targetLabel: `${doc.name} (${doc.pathCode})`
  };

  setMode('navigate');
  await goToGuideStep(0);
}

async function goToGuideStep(index) {
  if (!state.guide.active) return;
  const clamped = Math.max(0, Math.min(state.guide.chain.length - 1, index));
  state.guide.stepIndex = clamped;

  const nodeUid = state.guide.chain[clamped];
  const isFinal = clamped === state.guide.chain.length - 1;

  renderGuideBar();
  await selectNode(nodeUid, {
    pushHistory: true,
    highlightItemUid: isFinal ? state.guide.targetItemUid : null
  });

  if (isFinal) {
    showToast(`Arrived at ${state.guide.targetLabel}`);
  }
}

function stopGuidedNavigation() {
  state.guide.active = false;
  el.guideBar.classList.add('hidden');
  renderHotspots();
}

function renderGuideBar() {
  if (!state.guide.active) {
    el.guideBar.classList.add('hidden');
    return;
  }

  el.guideBar.classList.remove('hidden');
  el.guideTargetLabel.textContent = `Guiding to: ${state.guide.targetLabel}`;
  el.guidePrevBtn.disabled = state.guide.stepIndex === 0;
  el.guideNextBtn.disabled = state.guide.stepIndex >= state.guide.chain.length - 1;

  const frag = document.createDocumentFragment();
  state.guide.chain.forEach((uid, idx) => {
    const node = state.nodesMap.get(uid);
    const pill = makeEl('button', {
      className: 'guide-step-pill',
      type: 'button',
      text: node ? node.pathCode : String(idx + 1),
      title: node ? `${node.name} (${node.pathCode})` : ''
    });
    if (idx === state.guide.stepIndex) pill.classList.add('current');
    else if (idx < state.guide.stepIndex) pill.classList.add('visited');
    pill.addEventListener('click', () => goToGuideStep(idx));
    frag.appendChild(pill);
  });
  el.guideSteps.replaceChildren(frag);
}

el.guidePrevBtn.addEventListener('click', () => goToGuideStep(state.guide.stepIndex - 1));
el.guideNextBtn.addEventListener('click', () => goToGuideStep(state.guide.stepIndex + 1));
el.guideCloseBtn.addEventListener('click', stopGuidedNavigation);

// ---- Breadcrumbs & Spatial Tree ----
function renderBreadcrumbs() {
  if (!state.currentNodeId) {
    el.breadcrumbBar.replaceChildren();
    return;
  }

  const chain = [];
  let cur = state.nodesMap.get(state.currentNodeId);
  while (cur) {
    chain.unshift(cur);
    cur = cur.parentId ? state.nodesMap.get(cur.parentId) : null;
  }

  const frag = document.createDocumentFragment();
  chain.forEach((node, idx) => {
    if (idx > 0) {
      frag.appendChild(makeEl('span', { className: 'crumb-sep', text: '/' }));
    }
    const btn = makeEl('button', {
      className: `crumb-btn ${idx === chain.length - 1 ? 'active' : ''}`,
      type: 'button'
    });
    btn.append(
      makeEl('span', { className: 'path-badge', text: node.pathCode }),
      document.createTextNode(` ${node.name}`)
    );
    btn.addEventListener('click', () => selectNode(node.uid));
    frag.appendChild(btn);
  });
  el.breadcrumbBar.replaceChildren(frag);
}

function renderTree() {
  const roots = state.nodesByParent.get(null) || [];
  if (roots.length === 0) {
    const empty = makeEl('div', { className: 'drawer-empty' });
    empty.append(
      document.createTextNode('No locations yet. Click '),
      makeEl('strong', { text: '+ Root' }),
      document.createTextNode(' to start.')
    );
    el.treeContainer.replaceChildren(empty);
    return;
  }

  const frag = document.createDocumentFragment();
  for (const root of roots) {
    frag.appendChild(buildTreeNodeElement(root));
  }
  el.treeContainer.replaceChildren(frag);
}

function buildTreeNodeElement(node) {
  const wrap = document.createElement('div');
  const children = state.nodesByParent.get(node.uid) || [];
  const isExpanded = state.expandedTreeNodes.has(node.uid);

  const row = makeEl('div', {
    className: `tree-node-row ${node.uid === state.currentNodeId ? 'active' : ''}`
  });

  const toggle = makeEl('button', {
    className: 'tree-toggle',
    type: 'button',
    text: children.length ? (isExpanded ? '▼' : '▶') : '•'
  });
  toggle.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!children.length) return;
    if (isExpanded) state.expandedTreeNodes.delete(node.uid);
    else state.expandedTreeNodes.add(node.uid);
    renderTree();
  });

  row.append(
    toggle,
    makeEl('span', { className: 'path-badge', text: node.pathCode }),
    makeEl('span', { className: 'tree-label', text: node.name, title: `${node.name} (${node.type})` })
  );

  row.addEventListener('click', () => {
    selectNode(node.uid);
    el.leftSidebar.classList.remove('open');
  });
  wrap.appendChild(row);

  if (children.length && isExpanded) {
    const childWrap = makeEl('div', { className: 'tree-children' });
    for (const child of children) {
      childWrap.appendChild(buildTreeNodeElement(child));
    }
    wrap.appendChild(childWrap);
  }

  return wrap;
}

// ---- Scene Canvas, Image Memory Management & Hotspots ----
function revokeCurrentImageUrl() {
  if (state.currentObjectUrl) {
    URL.revokeObjectURL(state.currentObjectUrl);
    state.currentObjectUrl = null;
  }
}

window.addEventListener('pagehide', revokeCurrentImageUrl);

async function renderCurrentScene() {
  revokeCurrentImageUrl();
  resetViewportTransform();

  const node = state.currentNodeId ? state.nodesMap.get(state.currentNodeId) : null;
  if (!node) {
    el.canvasStage.classList.add('hidden');
    el.canvasEmpty.classList.remove('hidden');
    el.emptyTitle.textContent = 'No Location Selected';
    el.emptySubtitle.textContent = 'Create a root location (e.g., Main Lab Building) and upload a photo to start mapping hotspots.';
    el.emptyCreateRootBtn.classList.remove('hidden');
    el.emptyUploadLabel.classList.add('hidden');
    return;
  }

  const blob = node.imageId ? await LabDB.getImage(node.imageId) : null;
  if (!blob) {
    el.canvasStage.classList.add('hidden');
    el.canvasEmpty.classList.remove('hidden');
    el.emptyTitle.textContent = `${node.name} (${node.pathCode})`;
    el.emptySubtitle.textContent = 'No photo attached to this location yet. Upload a photo to draw interactive hotspots, or manage its inventory on the right.';
    el.emptyCreateRootBtn.classList.add('hidden');
    el.emptyUploadLabel.classList.remove('hidden');
    return;
  }

  state.currentObjectUrl = URL.createObjectURL(blob);
  el.sceneImage.src = state.currentObjectUrl;
  el.canvasEmpty.classList.add('hidden');
  el.canvasStage.classList.remove('hidden');
  renderHotspots();
}

function renderHotspots() {
  if (!state.currentNodeId) {
    el.hotspotLayer.replaceChildren();
    return;
  }

  const children = state.nodesByParent.get(state.currentNodeId) || [];
  const nextGuideUid =
    state.guide.active && state.guide.stepIndex < state.guide.chain.length - 1
      ? state.guide.chain[state.guide.stepIndex + 1]
      : null;

  const frag = document.createDocumentFragment();
  for (const child of children) {
    if (!child.coords) continue;
    const hs = makeEl('div', { className: 'hotspot' });
    if (state.mode === 'edit') hs.classList.add('edit-mode');
    if (child.uid === nextGuideUid) hs.classList.add('guide-target');

    hs.style.left = `${child.coords.x}%`;
    hs.style.top = `${child.coords.y}%`;
    hs.style.width = `${child.coords.w}%`;
    hs.style.height = `${child.coords.h}%`;

    const label = makeEl('div', { className: 'hotspot-label' });
    label.append(
      makeEl('span', { className: 'hs-code', text: child.pathCode }),
      document.createTextNode(` ${child.name}`)
    );
    hs.appendChild(label);

    if (state.mode === 'edit') {
      const del = makeEl('button', {
        className: 'hotspot-del-btn',
        type: 'button',
        text: '×',
        title: 'Delete hotspot & subtree'
      });
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        confirmDeleteNode(child);
      });
      hs.appendChild(del);
    }

    hs.addEventListener('click', (e) => {
      e.stopPropagation();
      if (state.guide.active && child.uid === nextGuideUid) {
        goToGuideStep(state.guide.stepIndex + 1);
      } else {
        selectNode(child.uid);
      }
    });

    frag.appendChild(hs);
  }
  el.hotspotLayer.replaceChildren(frag);
}

// ---- Zoom, Pan & Hotspot Drawing ----
function applyViewportTransform() {
  const { scale, tx, ty } = state.viewport;
  el.canvasStage.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
  el.zoomLabel.textContent = `${Math.round(scale * 100)}%`;
}

function resetViewportTransform() {
  state.viewport.scale = 1;
  state.viewport.tx = 0;
  state.viewport.ty = 0;
  applyViewportTransform();
}

el.zoomInBtn.addEventListener('click', () => {
  state.viewport.scale = Math.min(5, state.viewport.scale * 1.25);
  applyViewportTransform();
});

el.zoomOutBtn.addEventListener('click', () => {
  state.viewport.scale = Math.max(0.4, state.viewport.scale / 1.25);
  applyViewportTransform();
});

el.zoomResetBtn.addEventListener('click', resetViewportTransform);

el.canvasViewport.addEventListener('wheel', (e) => {
  if (el.canvasStage.classList.contains('hidden')) return;
  e.preventDefault();
  const factor = e.deltaY < 0 ? 1.12 : 0.89;
  state.viewport.scale = Math.min(5, Math.max(0.4, state.viewport.scale * factor));
  applyViewportTransform();
}, { passive: false });

el.canvasViewport.addEventListener('pointerdown', (e) => {
  if (el.canvasStage.classList.contains('hidden')) return;
  if (e.target.closest('.hotspot')) return;

  if (state.mode === 'edit' && e.button === 0) {
    const rect = el.hotspotLayer.getBoundingClientRect();
    const xPct = ((e.clientX - rect.left) / rect.width) * 100;
    const yPct = ((e.clientY - rect.top) / rect.height) * 100;
    if (xPct < 0 || xPct > 100 || yPct < 0 || yPct > 100) return;

    state.drawing.active = true;
    state.drawing.startX = xPct;
    state.drawing.startY = yPct;

    const preview = makeEl('div', { className: 'draw-preview' });
    preview.style.left = `${xPct}%`;
    preview.style.top = `${yPct}%`;
    preview.style.width = '0%';
    preview.style.height = '0%';
    el.hotspotLayer.appendChild(preview);
    state.drawing.previewEl = preview;
    return;
  }

  state.viewport.isPanning = true;
  state.viewport.panStartX = e.clientX - state.viewport.tx;
  state.viewport.panStartY = e.clientY - state.viewport.ty;
  el.canvasViewport.classList.add('panning');
});

window.addEventListener('pointermove', (e) => {
  if (state.drawing.active && state.drawing.previewEl) {
    const rect = el.hotspotLayer.getBoundingClientRect();
    const curX = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
    const curY = Math.max(0, Math.min(100, ((e.clientY - rect.top) / rect.height) * 100));
    const x = Math.min(state.drawing.startX, curX);
    const y = Math.min(state.drawing.startY, curY);
    const w = Math.abs(curX - state.drawing.startX);
    const h = Math.abs(curY - state.drawing.startY);

    state.drawing.previewEl.style.left = `${x}%`;
    state.drawing.previewEl.style.top = `${y}%`;
    state.drawing.previewEl.style.width = `${w}%`;
    state.drawing.previewEl.style.height = `${h}%`;
    return;
  }

  if (state.viewport.isPanning) {
    state.viewport.tx = e.clientX - state.viewport.panStartX;
    state.viewport.ty = e.clientY - state.viewport.panStartY;
    applyViewportTransform();
  }
});

window.addEventListener('pointerup', async () => {
  if (state.drawing.active && state.drawing.previewEl) {
    const prev = state.drawing.previewEl;
    const coords = {
      x: parseFloat(prev.style.left),
      y: parseFloat(prev.style.top),
      w: parseFloat(prev.style.width),
      h: parseFloat(prev.style.height)
    };
    prev.remove();
    state.drawing.active = false;
    state.drawing.previewEl = null;

    if (coords.w >= 1.5 && coords.h >= 1.5) {
      const name = prompt('Name for this new hotspot location (e.g., Freezer B, Shelf 2):');
      if (name && name.trim()) {
        await createChildNode(state.currentNodeId, name.trim(), 'Container', coords);
      }
    }
    return;
  }

  if (state.viewport.isPanning) {
    state.viewport.isPanning = false;
    el.canvasViewport.classList.remove('panning');
  }
});

// ---- Mode Switching ----
function setMode(mode) {
  state.mode = mode;
  el.modeNavBtn.classList.toggle('active', mode === 'navigate');
  el.modeEditBtn.classList.toggle('active', mode === 'edit');
  el.editHint.classList.toggle('hidden', mode !== 'edit');
  el.canvasViewport.classList.toggle('edit-cursor', mode === 'edit');
  renderHotspots();
}

el.modeNavBtn.addEventListener('click', () => setMode('navigate'));
el.modeEditBtn.addEventListener('click', () => setMode('edit'));

// ---- Node CRUD & Image Upload ----
async function createChildNode(parentId, name, type = 'Building', coords = null) {
  const parent = parentId ? state.nodesMap.get(parentId) : null;
  const siblings = state.nodesByParent.get(parentId || null) || [];
  const pathCode = LabDB.computeNextChildPathCode(parent ? parent.pathCode : null, siblings);

  const node = await LabDB.putNode({
    uid: LabDB.generateUID('node'),
    parentId: parentId || null,
    pathCode,
    name,
    type,
    coords,
    imageId: null,
    createdAt: Date.now(),
    updatedAt: Date.now()
  });

  const allNodes = Array.from(state.nodesMap.values());
  allNodes.push(node);
  rebuildNodeMaps(allNodes);

  if (parentId) state.expandedTreeNodes.add(parentId);
  searchWorker.postMessage({ type: 'UPSERT_NODE', node });
  renderTree();
  renderHotspots();
  showToast(`Created "${node.name}" (${node.pathCode})`);
  return node;
}

async function handleAddRoot() {
  const name = prompt('Enter root location name (e.g., Main Lab Building):');
  if (!name || !name.trim()) return;
  const node = await createChildNode(null, name.trim(), 'Building', null);
  await selectNode(node.uid);
}

el.addRootBtn.addEventListener('click', handleAddRoot);
el.emptyCreateRootBtn.addEventListener('click', handleAddRoot);

function renderRightDrawer() {
  const node = state.currentNodeId ? state.nodesMap.get(state.currentNodeId) : null;
  if (!node) {
    el.noNodeSelected.classList.remove('hidden');
    el.nodeActiveWrap.classList.add('hidden');
    return;
  }

  el.noNodeSelected.classList.add('hidden');
  el.nodeActiveWrap.classList.remove('hidden');

  el.nodePathBadge.textContent = node.pathCode;
  el.nodeNameInput.value = node.name;
  el.nodeTypeSelect.value = node.type || 'Container';
  el.removeImageBtn.classList.toggle('hidden', !node.imageId);

  const allNodes = Array.from(state.nodesMap.values()).sort((a, b) =>
    comparePathCodes(a.pathCode, b.pathCode)
  );
  const frag = document.createDocumentFragment();
  const rootOpt = document.createElement('option');
  rootOpt.value = '';
  rootOpt.textContent = '(Root Level)';
  frag.appendChild(rootOpt);

  for (const candidate of allNodes) {
    if (candidate.uid === node.uid) continue;
    const opt = document.createElement('option');
    opt.value = candidate.uid;
    opt.textContent = `[${candidate.pathCode}] ${candidate.name}`;
    if (candidate.uid === node.parentId) opt.selected = true;
    frag.appendChild(opt);
  }
  el.nodeParentSelect.replaceChildren(frag);
}

el.saveNodeBtn.addEventListener('click', async () => {
  const node = state.nodesMap.get(state.currentNodeId);
  if (!node) return;

  const newName = el.nodeNameInput.value.trim() || node.name;
  const newType = el.nodeTypeSelect.value;
  const newParentId = el.nodeParentSelect.value || null;

  node.name = newName;
  node.type = newType;
  node.updatedAt = Date.now();
  await LabDB.putNode(node);

  if (newParentId !== (node.parentId || null)) {
    try {
      const { updatedNodes, updatedItems } = await LabDB.moveNodeSubtree(node.uid, newParentId);
      const allNodes = await LabDB.getAllNodes();
      rebuildNodeMaps(allNodes);
      searchWorker.postMessage({ type: 'UPSERT_NODES_BULK', nodes: updatedNodes });
      if (updatedItems.length) {
        searchWorker.postMessage({ type: 'UPSERT_ITEMS_BULK', items: updatedItems });
      }
      showToast(`Moved to new address ${state.nodesMap.get(node.uid).pathCode}`);
    } catch (err) {
      showToast(err.message);
    }
  } else {
    searchWorker.postMessage({ type: 'UPSERT_NODE', node });
    showToast('Location details saved');
  }

  await selectNode(node.uid, { pushHistory: false });
});

async function handleImageUpload(file) {
  const node = state.nodesMap.get(state.currentNodeId);
  if (!node || !file) return;

  try {
    showToast('Compressing & saving image...');
    const compressedBlob = await LabDB.compressImageFile(file);
    const oldImageId = node.imageId;
    const newImageId = LabDB.generateUID('img');

    await LabDB.putImage(newImageId, compressedBlob);
    node.imageId = newImageId;
    node.updatedAt = Date.now();
    await LabDB.putNode(node);

    if (oldImageId) await LabDB.deleteImage(oldImageId);

    const kb = Math.round(compressedBlob.size / 1024);
    showToast(`Photo saved (${kb} KB)`);
    renderRightDrawer();
    await renderCurrentScene();
  } catch (err) {
    showToast(`Image upload rejected: ${err.message}`);
  }
}

el.nodeImageInput.addEventListener('change', (e) => {
  if (e.target.files[0]) handleImageUpload(e.target.files[0]);
  e.target.value = '';
});

el.emptyImageInput.addEventListener('change', (e) => {
  if (e.target.files[0]) handleImageUpload(e.target.files[0]);
  e.target.value = '';
});

el.removeImageBtn.addEventListener('click', async () => {
  const node = state.nodesMap.get(state.currentNodeId);
  if (!node || !node.imageId) return;
  if (!confirm('Remove photo from this location?')) return;
  await LabDB.deleteImage(node.imageId);
  node.imageId = null;
  await LabDB.putNode(node);
  renderRightDrawer();
  await renderCurrentScene();
  showToast('Photo removed');
});

async function confirmDeleteNode(node) {
  if (!confirm(`Delete "${node.name}" (${node.pathCode}) and ALL child locations and items inside it?`)) {
    return;
  }
  const parentId = node.parentId;
  const { deletedNodeUids, deletedItemUids } = await LabDB.deleteNodeSubtree(node.uid);
  searchWorker.postMessage({ type: 'DELETE_NODES', uids: deletedNodeUids });
  if (deletedItemUids.length) {
    searchWorker.postMessage({ type: 'DELETE_ITEMS', uids: deletedItemUids });
  }

  const remaining = await LabDB.getAllNodes();
  rebuildNodeMaps(remaining);
  renderTree();

  if (state.currentNodeId === node.uid || !state.nodesMap.has(state.currentNodeId)) {
    if (parentId && state.nodesMap.has(parentId)) {
      await selectNode(parentId, { pushHistory: false });
    } else {
      const roots = state.nodesByParent.get(null) || [];
      if (roots.length) await selectNode(roots[0].uid, { pushHistory: false });
      else {
        state.currentNodeId = null;
        await renderCurrentScene();
        renderRightDrawer();
        renderBreadcrumbs();
      }
    }
  } else {
    renderHotspots();
  }

  showToast(`Deleted ${deletedNodeUids.length} location(s) & ${deletedItemUids.length} item(s)`);
}

el.deleteNodeBtn.addEventListener('click', () => {
  const node = state.nodesMap.get(state.currentNodeId);
  if (node) confirmDeleteNode(node);
});

// ---- Node Inventory List & Inline Filtering ----
async function loadCurrentNodeItems() {
  if (!state.currentNodeId) {
    state.currentItems = [];
    state.filteredItems = [];
    el.itemCountBadge.textContent = '0';
    itemVirtualList.setItems([]);
    return;
  }

  state.currentItems = await LabDB.getItemsByNode(state.currentNodeId);
  state.currentItems.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  applyInlineItemFilter();
}

function applyInlineItemFilter() {
  const q = el.nodeItemFilter.value.trim().toLowerCase();
  if (!q) {
    state.filteredItems = state.currentItems;
  } else {
    state.filteredItems = state.currentItems.filter((it) => {
      if (it.name.toLowerCase().includes(q)) return true;
      if ((it.category || '').toLowerCase().includes(q)) return true;
      return (it.fields || []).some(
        (f) => f.key.toLowerCase().includes(q) || f.value.toLowerCase().includes(q)
      );
    });
  }
  el.itemCountBadge.textContent = state.filteredItems.length.toLocaleString();
  itemVirtualList.setItems(state.filteredItems);
}

el.nodeItemFilter.addEventListener('input', debounce(applyInlineItemFilter, 60));

// ---- Dynamic Item Form Builder Modal ----
function populateTemplateSelect(selectedName) {
  const frag = document.createDocumentFragment();
  for (const tpl of state.templates) {
    const opt = document.createElement('option');
    opt.value = tpl.name;
    opt.textContent = tpl.name;
    if (tpl.name === selectedName) opt.selected = true;
    frag.appendChild(opt);
  }
  el.itemCategorySelect.replaceChildren(frag);
}

function addKvRow(key = '', value = '') {
  const row = makeEl('div', { className: 'kv-row' });

  const keyInp = makeEl('input', {
    className: 'kv-key',
    type: 'text',
    attrs: { list: 'knownKeysDatalist', placeholder: 'Field key (e.g., CAS)', maxlength: '100' }
  });
  keyInp.value = key;

  const valInp = makeEl('input', {
    className: 'kv-val',
    type: 'text',
    attrs: { placeholder: 'Value', maxlength: '500' }
  });
  valInp.value = value;

  const controls = makeEl('div', { className: 'kv-row-controls' });
  const upBtn = makeEl('button', { className: 'icon-btn', type: 'button', text: '↑', title: 'Move Up' });
  const downBtn = makeEl('button', { className: 'icon-btn', type: 'button', text: '↓', title: 'Move Down' });
  const rmBtn = makeEl('button', { className: 'icon-btn btn-danger', type: 'button', text: '×', title: 'Remove' });

  upBtn.addEventListener('click', () => {
    if (row.previousElementSibling) el.kvRowsContainer.insertBefore(row, row.previousElementSibling);
  });
  downBtn.addEventListener('click', () => {
    if (row.nextElementSibling) el.kvRowsContainer.insertBefore(row.nextElementSibling, row);
  });
  rmBtn.addEventListener('click', () => row.remove());

  controls.append(upBtn, downBtn, rmBtn);
  row.append(keyInp, valInp, controls);
  el.kvRowsContainer.appendChild(row);
}

function openItemModal(item = null) {
  if (!state.currentNodeId) return;
  state.editingItemUid = item ? item.uid : null;
  el.itemModalTitle.textContent = item ? 'Edit Inventory Item' : 'Add Inventory Item';
  el.itemNameInput.value = item ? item.name : '';

  const defaultCat = item ? item.category : (state.templates[0]?.name || 'General');
  populateTemplateSelect(defaultCat);
  el.kvRowsContainer.replaceChildren();

  if (item && item.fields && item.fields.length) {
    for (const f of item.fields) addKvRow(f.key, f.value);
  } else if (!item) {
    const tpl = state.templates.find((t) => t.name === defaultCat);
    if (tpl) {
      for (const k of tpl.defaultKeys || []) addKvRow(k, '');
    }
  }

  el.itemModal.classList.remove('hidden');
  el.itemNameInput.focus();
}

function closeItemModal() {
  el.itemModal.classList.add('hidden');
  state.editingItemUid = null;
}

el.addItemBtn.addEventListener('click', () => openItemModal(null));
el.closeItemModalBtn.addEventListener('click', closeItemModal);
el.cancelItemModalBtn.addEventListener('click', closeItemModal);
el.addKvRowBtn.addEventListener('click', () => addKvRow('', ''));

el.itemCategorySelect.addEventListener('change', () => {
  if (state.editingItemUid) return;
  const tpl = state.templates.find((t) => t.name === el.itemCategorySelect.value);
  if (!tpl) return;
  el.kvRowsContainer.replaceChildren();
  for (const k of tpl.defaultKeys || []) addKvRow(k, '');
});

el.saveTemplateBtn.addEventListener('click', async () => {
  const name = prompt('New template name (e.g., Plasmid, Antibody):');
  if (!name || !name.trim()) return;
  const keys = Array.from(el.kvRowsContainer.querySelectorAll('.kv-key'))
    .map((inp) => inp.value.trim())
    .filter(Boolean);

  const tpl = await LabDB.putTemplate({
    uid: LabDB.generateUID('tpl'),
    name: name.trim(),
    defaultKeys: keys
  });
  state.templates.push(tpl);
  populateTemplateSelect(tpl.name);
  for (const k of tpl.defaultKeys) state.knownKeys.add(k);
  refreshKnownKeysDatalist();
  showToast(`Saved template "${tpl.name}"`);
});

el.itemForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const node = state.nodesMap.get(state.currentNodeId);
  if (!node) return;

  const name = el.itemNameInput.value.trim();
  if (!name) return;

  const fields = [];
  el.kvRowsContainer.querySelectorAll('.kv-row').forEach((row) => {
    const k = row.querySelector('.kv-key').value.trim();
    const v = row.querySelector('.kv-val').value.trim();
    if (k || v) {
      fields.push({ key: k || 'Note', value: v });
      if (k) state.knownKeys.add(k);
    }
  });

  const now = Date.now();
  const existing = state.editingItemUid
    ? state.currentItems.find((i) => i.uid === state.editingItemUid)
    : null;

  const item = await LabDB.putItem({
    uid: existing ? existing.uid : LabDB.generateUID('item'),
    nodeId: node.uid,
    pathCode: node.pathCode,
    name,
    category: el.itemCategorySelect.value || 'General',
    fields,
    createdAt: existing ? existing.createdAt : now,
    updatedAt: now
  });

  searchWorker.postMessage({ type: 'UPSERT_ITEM', item });
  refreshKnownKeysDatalist();
  closeItemModal();
  await loadCurrentNodeItems();
  showToast(existing ? 'Item updated' : 'Item added');
});

async function duplicateItem(item) {
  const now = Date.now();
  const copy = await LabDB.putItem({
    ...item,
    uid: LabDB.generateUID('item'),
    name: `${item.name} (Copy)`,
    fields: (item.fields || []).map((f) => ({ key: f.key, value: f.value })),
    createdAt: now,
    updatedAt: now
  });
  searchWorker.postMessage({ type: 'UPSERT_ITEM', item: copy });
  await loadCurrentNodeItems();
  showToast(`Duplicated "${item.name}"`);
}

async function deleteItem(item) {
  if (!confirm(`Delete "${item.name}"?`)) return;
  await LabDB.deleteItem(item.uid);
  searchWorker.postMessage({ type: 'DELETE_ITEMS', uids: [item.uid] });
  await loadCurrentNodeItems();
  showToast('Item deleted');
}

// ---- Global Search Input ----
const triggerSearch = debounce(() => {
  const q = el.searchInput.value.trim();
  el.clearSearchBtn.classList.toggle('hidden', !q);
  if (!q) {
    el.searchResultsWrap.classList.add('hidden');
    el.searchStats.textContent = `Indexed ${state.totalIndexed.toLocaleString()} records`;
    return;
  }
  state.searchRequestId++;
  searchWorker.postMessage({
    type: 'SEARCH',
    query: q,
    requestId: state.searchRequestId,
    limit: 2000
  });
}, 60);

el.searchInput.addEventListener('input', triggerSearch);
el.clearSearchBtn.addEventListener('click', () => {
  el.searchInput.value = '';
  triggerSearch();
  el.searchInput.focus();
});

// ---- Portable Export & Import + 10k Seed Utility ----
el.settingsBtn.addEventListener('click', () => el.settingsModal.classList.remove('hidden'));
el.closeSettingsModalBtn.addEventListener('click', () => el.settingsModal.classList.add('hidden'));

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// Safe JSON parser stripping prototype-pollution keys
function safeJsonParse(text) {
  return JSON.parse(text, (key, value) => {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      return undefined;
    }
    return value;
  });
}

el.exportJsonBtn.addEventListener('click', async () => {
  const [nodes, items, templates] = await Promise.all([
    LabDB.getAllNodes(),
    LabDB.getAllItems(),
    LabDB.getAllTemplates()
  ]);
  const payload = {
    format: 'labgps-light-json',
    version: 1,
    exportedAt: new Date().toISOString(),
    nodes,
    items,
    templates
  };
  const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
  triggerDownload(blob, `labgps-data-${Date.now()}.json`);
  showToast('Lightweight Data JSON exported');
});

el.importJsonInput.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  if (!confirm('Import Data JSON? This will replace existing nodes, items, and templates.')) return;

  try {
    const text = await file.text();
    const data = safeJsonParse(text);
    if (!data || typeof data !== 'object') throw new Error('Invalid JSON structure');
    await LabDB.clearAll();
    if (Array.isArray(data.templates)) {
      for (const t of data.templates) {
        const clean = LabDB.sanitizeTemplate(t);
        if (clean) await LabDB.putTemplate(clean);
      }
    }
    if (Array.isArray(data.nodes)) await LabDB.putNodesBulk(data.nodes);
    if (Array.isArray(data.items)) await LabDB.putItemsBulk(data.items);
    await loadAllData();
    showToast('Data JSON imported and validated');
  } catch (err) {
    showToast(`Import failed: ${err.message}`);
  }
});

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      resolve(res.slice(res.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function base64ToBlob(b64, mime = 'image/webp') {
  if (!LabDB.isAllowedImageMime(mime)) {
    throw new Error(`Blocked unsafe image MIME type: ${mime}`);
  }
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

el.exportFullBtn.addEventListener('click', async () => {
  el.backupProgress.textContent = 'Streaming records...';
  const [nodes, items, templates, imageIds] = await Promise.all([
    LabDB.getAllNodes(),
    LabDB.getAllItems(),
    LabDB.getAllTemplates(),
    LabDB.getAllImageIds()
  ]);

  const parts = [];
  parts.push(JSON.stringify({ type: 'meta', format: 'labgps-ndjson', version: 1, exportedAt: new Date().toISOString() }) + '\n');
  for (const t of templates) parts.push(JSON.stringify({ type: 'template', data: t }) + '\n');
  for (const n of nodes) parts.push(JSON.stringify({ type: 'node', data: n }) + '\n');
  for (const it of items) parts.push(JSON.stringify({ type: 'item', data: it }) + '\n');

  for (let i = 0; i < imageIds.length; i++) {
    const imgId = imageIds[i];
    el.backupProgress.textContent = `Encoding image ${i + 1} / ${imageIds.length}...`;
    const blob = await LabDB.getImage(imgId);
    if (blob) {
      const b64 = await blobToBase64(blob);
      parts.push(JSON.stringify({ type: 'image', imageId: imgId, mime: blob.type || 'image/webp', data: b64 }) + '\n');
    }
  }

  const outBlob = new Blob(parts, { type: 'application/x-ndjson' });
  triggerDownload(outBlob, `labgps-full-backup-${Date.now()}.ndjson`);
  el.backupProgress.textContent = `Export complete (${(outBlob.size / (1024 * 1024)).toFixed(2)} MB).`;
  showToast('Full portable backup exported');
});

el.importFullInput.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  if (!confirm('Import Full Backup? This will overwrite all current local data and images.')) return;

  try {
    el.backupProgress.textContent = 'Clearing existing database...';
    await LabDB.clearAll();

    const reader = file.stream().getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let nodeBatch = [];
    let itemBatch = [];
    const counts = { nodes: 0, items: 0, images: 0, skipped: 0 };

    async function flushBatches() {
      if (nodeBatch.length) {
        await LabDB.putNodesBulk(nodeBatch);
        nodeBatch = [];
      }
      if (itemBatch.length) {
        await LabDB.putItemsBulk(itemBatch);
        itemBatch = [];
      }
    }

    async function processLine(line) {
      if (!line.trim()) return;
      const rec = safeJsonParse(line);
      if (!rec || typeof rec !== 'object') return;

      if (rec.type === 'template') {
        const clean = LabDB.sanitizeTemplate(rec.data);
        if (clean) await LabDB.putTemplate(clean);
        else counts.skipped++;
      } else if (rec.type === 'node') {
        const clean = LabDB.sanitizeNode(rec.data);
        if (clean) {
          nodeBatch.push(clean);
          counts.nodes++;
          if (nodeBatch.length >= 500) await flushBatches();
        } else {
          counts.skipped++;
        }
      } else if (rec.type === 'item') {
        const clean = LabDB.sanitizeItem(rec.data);
        if (clean) {
          itemBatch.push(clean);
          counts.items++;
          if (itemBatch.length >= 1500) await flushBatches();
        } else {
          counts.skipped++;
        }
      } else if (rec.type === 'image') {
        if (typeof rec.imageId === 'string' && typeof rec.data === 'string' && LabDB.isAllowedImageMime(rec.mime)) {
          const blob = base64ToBlob(rec.data, rec.mime);
          await LabDB.putImage(rec.imageId, blob);
          counts.images++;
        } else {
          counts.skipped++;
        }
      }
    }

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nlIdx;
      while ((nlIdx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nlIdx);
        buffer = buffer.slice(nlIdx + 1);
        await processLine(line);
      }
      el.backupProgress.textContent = `Imported ${counts.nodes} locations, ${counts.items} items, ${counts.images} images...`;
    }

    if (buffer.trim()) await processLine(buffer);
    await flushBatches();

    const skipNote = counts.skipped ? ` (${counts.skipped} invalid skipped)` : '';
    el.backupProgress.textContent = `Done! Restored ${counts.nodes} locations, ${counts.items} items, ${counts.images} images${skipNote}.`;
    await loadAllData();
    showToast('Full backup restored & validated');
  } catch (err) {
    el.backupProgress.textContent = `Error: ${err.message}`;
    showToast('Full backup import failed');
  }
});

el.seed10kBtn.addEventListener('click', async () => {
  el.seed10kBtn.disabled = true;
  el.seedStatus.textContent = 'Generating 10,000 sample cultures & chemicals...';
  try {
    const { count, ms } = await LabDB.seedBulkTestData(10000, (msg) => {
      el.seedStatus.textContent = msg;
    });
    el.seedStatus.textContent = `Seeded ${count.toLocaleString()} items in ${ms}ms. Re-indexing worker...`;
    await loadAllData();
    showToast(`Seeded 10,000 items in ${ms}ms`);
  } finally {
    el.seed10kBtn.disabled = false;
  }
});

el.clearAllDataBtn.addEventListener('click', async () => {
  if (!confirm('Permanently wipe ALL locations, images, and inventory items from this browser?')) return;
  await LabDB.clearAll();
  state.currentNodeId = null;
  state.historyStack = [];
  state.historyIndex = -1;
  stopGuidedNavigation();
  await loadAllData();
  el.seedStatus.textContent = 'Database wiped.';
  showToast('All local data wiped');
});

// ---- Mobile Drawer Toggles ----
el.toggleLeftBtn.addEventListener('click', () => {
  el.leftSidebar.classList.toggle('open');
  el.rightDrawer.classList.remove('open');
});

el.toggleRightBtn.addEventListener('click', () => {
  el.rightDrawer.classList.toggle('open');
  el.leftSidebar.classList.remove('open');
});

// ---- Boot ----
loadAllData();
