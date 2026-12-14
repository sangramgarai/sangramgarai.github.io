/* LabMap Engine v5: Multi-Workspace Safe IndexedDB + Attachments + Notes + Area/Item Inverted Search */

const DB_NAME = 'LabMapDB_v5';
const DB_VERSION = 1;

function makeKey(wsId, addr) {
  return `${wsId}::${addr}`;
}

class LabDB {
  constructor() {
    this.db = null;
    this.memoryFallback = false;
    this.mem = {
      workspaces: new Map(),
      nodes: new Map(),
      items: new Map(),
      images: new Map(),
      attachments: new Map()
    };
  }

  open() {
    if (this.db || this.memoryFallback) return Promise.resolve();
    return new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') {
        this.memoryFallback = true;
        return resolve();
      }
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains('workspaces')) {
            db.createObjectStore('workspaces', { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains('nodes')) {
            const ns = db.createObjectStore('nodes', { keyPath: 'key' });
            ns.createIndex('wsId', 'wsId', { unique: false });
          }
          if (!db.objectStoreNames.contains('items')) {
            const is = db.createObjectStore('items', { keyPath: 'key' });
            is.createIndex('wsId', 'wsId', { unique: false });
            is.createIndex('nodeKey', 'nodeKey', { unique: false });
          }
          if (!db.objectStoreNames.contains('images')) {
            const ims = db.createObjectStore('images', { keyPath: 'id' });
            ims.createIndex('wsId', 'wsId', { unique: false });
          }
          if (!db.objectStoreNames.contains('attachments')) {
            const as = db.createObjectStore('attachments', { keyPath: 'id' });
            as.createIndex('wsId', 'wsId', { unique: false });
          }
        };
        req.onsuccess = () => { this.db = req.result; resolve(); };
        req.onerror = () => { this.memoryFallback = true; resolve(); };
      } catch {
        this.memoryFallback = true;
        resolve();
      }
    });
  }

  tx(stores, mode = 'readonly') {
    return this.db.transaction(stores, mode);
  }

  reqToPromise(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  _keyField(store) {
    return (store === 'workspaces' || store === 'images' || store === 'attachments') ? 'id' : 'key';
  }

  async getAll(store) {
    if (this.memoryFallback) return Array.from(this.mem[store].values());
    return this.reqToPromise(this.tx(store).objectStore(store).getAll());
  }

  async get(store, key) {
    if (this.memoryFallback) return this.mem[store].get(key) || null;
    return this.reqToPromise(this.tx(store).objectStore(store).get(key));
  }

  async put(store, value) {
    if (this.memoryFallback) {
      this.mem[store].set(value[this._keyField(store)], value);
      return;
    }
    return this.reqToPromise(this.tx(store, 'readwrite').objectStore(store).put(value));
  }

  async del(store, key) {
    if (this.memoryFallback) {
      this.mem[store].delete(key);
      return;
    }
    return this.reqToPromise(this.tx(store, 'readwrite').objectStore(store).delete(key));
  }

  async getItemsByNodeKey(nodeKey) {
    if (this.memoryFallback) {
      return Array.from(this.mem.items.values()).filter((i) => i.nodeKey === nodeKey);
    }
    const idx = this.tx('items').objectStore('items').index('nodeKey');
    return this.reqToPromise(idx.getAll(nodeKey));
  }

  async getByWorkspace(store, wsId) {
    if (this.memoryFallback) {
      return Array.from(this.mem[store].values()).filter((r) => r.wsId === wsId);
    }
    const idx = this.tx(store).objectStore(store).index('wsId');
    return this.reqToPromise(idx.getAll(wsId));
  }

  async bulkPut(store, records) {
    if (!records.length) return;
    if (this.memoryFallback) {
      const kf = this._keyField(store);
      for (const r of records) this.mem[store].set(r[kf], r);
      return;
    }
    return new Promise((resolve, reject) => {
      const t = this.tx(store, 'readwrite');
      const os = t.objectStore(store);
      for (const r of records) os.put(r);
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    });
  }

  async bulkDel(store, keys) {
    if (!keys.length) return;
    if (this.memoryFallback) {
      for (const k of keys) this.mem[store].delete(k);
      return;
    }
    return new Promise((resolve, reject) => {
      const t = this.tx(store, 'readwrite');
      const os = t.objectStore(store);
      for (const k of keys) os.delete(k);
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    });
  }
}

/* Fast In-Memory Inverted Token + Sorted Prefix Search Index (Areas + Items + Notes + Attachments) */
class FastLabIndex {
  constructor() {
    this.tokenMap = new Map();
    this.docTokens = new Map();
    this.docs = new Map();
    this.sortedTokens = [];
    this.dirtySort = false;
  }

  static tokenize(text) {
    if (!text) return [];
    return String(text)
      .toLowerCase()
      .split(/[^a-z0-9.+-]+/)
      .filter((t) => t.length > 0);
  }

  clear() {
    this.tokenMap.clear();
    this.docTokens.clear();
    this.docs.clear();
    this.sortedTokens = [];
    this.dirtySort = false;
  }

  _indexDoc(docKey, tokens, docMeta) {
    this.remove(docKey);
    for (const tok of tokens) {
      let set = this.tokenMap.get(tok);
      if (!set) {
        set = new Set();
        this.tokenMap.set(tok, set);
        this.dirtySort = true;
      }
      set.add(docKey);
    }
    this.docTokens.set(docKey, tokens);
    this.docs.set(docKey, docMeta);
  }

  upsertNode(node) {
    const docKey = `node::${node.key}`;
    const tokens = new Set();
    const addStr = (s) => {
      for (const t of FastLabIndex.tokenize(s)) tokens.add(t);
    };
    addStr(node.name);
    addStr(node.addr);
    this._indexDoc(docKey, tokens, {
      docKey,
      docType: 'node',
      wsId: node.wsId,
      addr: node.addr,
      nodeAddr: node.addr,
      name: node.name,
      category: 'Area / Location',
      preview: node.parentAddr ? 'Sub-location' : 'Root Location'
    });
  }

  removeNode(nodeKey) {
    this.remove(`node::${nodeKey}`);
  }

  upsertItem(item) {
    const docKey = `item::${item.key}`;
    const tokens = new Set();
    const addStr = (s) => {
      for (const t of FastLabIndex.tokenize(s)) tokens.add(t);
    };

    addStr(item.name);
    addStr(item.category);
    addStr(item.addr);
    if (item.notes) addStr(item.notes);

    const previewParts = [];
    if (Array.isArray(item.fields)) {
      for (const f of item.fields) {
        addStr(f.k);
        addStr(f.v);
        if (previewParts.length < 3 && f.k && f.v) {
          previewParts.push(`${f.k}: ${f.v}`);
        }
      }
    }
    if (Array.isArray(item.attachments)) {
      for (const att of item.attachments) {
        addStr(att.name);
      }
      if (item.attachments.length) {
        previewParts.push(`📎 ${item.attachments.length} file${item.attachments.length > 1 ? 's' : ''}`);
      }
    }
    if (item.notes && previewParts.length < 3) {
      previewParts.push(item.notes.slice(0, 60));
    }

    this._indexDoc(docKey, tokens, {
      docKey,
      docType: 'item',
      wsId: item.wsId,
      addr: item.addr,
      nodeAddr: item.nodeAddr,
      name: item.name,
      category: item.category || 'Item',
      preview: previewParts.join(' · ')
    });
  }

  removeItem(itemKey) {
    this.remove(`item::${itemKey}`);
  }

  remove(docKey) {
    const oldTokens = this.docTokens.get(docKey);
    if (oldTokens) {
      for (const tok of oldTokens) {
        const set = this.tokenMap.get(tok);
        if (set) {
          set.delete(docKey);
          if (set.size === 0) {
            this.tokenMap.delete(tok);
            this.dirtySort = true;
          }
        }
      }
      this.docTokens.delete(docKey);
    }
    this.docs.delete(docKey);
  }

  ensureSorted() {
    if (!this.dirtySort) return;
    this.sortedTokens = Array.from(this.tokenMap.keys()).sort();
    this.dirtySort = false;
  }

  matchPrefix(prefix) {
    this.ensureSorted();
    const arr = this.sortedTokens;
    let lo = 0, hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (arr[mid] < prefix) lo = mid + 1;
      else hi = mid;
    }
    const hits = new Set();
    let scannedTokens = 0;
    while (lo < arr.length && arr[lo].startsWith(prefix)) {
      const set = this.tokenMap.get(arr[lo]);
      if (set) {
        for (const k of set) hits.add(k);
      }
      lo++;
      if (++scannedTokens > 250) break;
    }
    return hits;
  }

  search(query, limit = 50) {
    const t0 = performance.now();
    const terms = FastLabIndex.tokenize(query);
    if (!terms.length) return { results: [], total: 0, ms: 0 };

    const sortedTerms = [...terms].sort((a, b) => b.length - a.length);
    let currentSet = null;

    for (const term of sortedTerms) {
      const termHits = this.matchPrefix(term);
      if (termHits.size === 0) {
        return { results: [], total: 0, ms: +(performance.now() - t0).toFixed(2) };
      }
      if (currentSet === null) {
        currentSet = termHits;
      } else {
        const next = new Set();
        const [small, big] = currentSet.size < termHits.size ? [currentSet, termHits] : [termHits, currentSet];
        for (const k of small) {
          if (big.has(k)) next.add(k);
        }
        currentSet = next;
        if (currentSet.size === 0) {
          return { results: [], total: 0, ms: +(performance.now() - t0).toFixed(2) };
        }
      }
    }

    const total = currentSet.size;
    const nodeResults = [];
    const itemResults = [];
    for (const docKey of currentSet) {
      const doc = this.docs.get(docKey);
      if (!doc) continue;
      if (doc.docType === 'node') {
        nodeResults.push(doc);
      } else if (itemResults.length < limit) {
        itemResults.push(doc);
      }
    }
    const results = [...nodeResults, ...itemResults].slice(0, limit);
    return { results, total, ms: +(performance.now() - t0).toFixed(2) };
  }
}

/* Address Utilities */
const AddrUtil = {
  getPathSteps(nodeAddr) {
    if (!nodeAddr) return [];
    const parts = nodeAddr.split('.');
    const steps = [];
    for (let i = 0; i < parts.length; i++) {
      steps.push(parts.slice(0, i + 1).join('.'));
    }
    return steps;
  },
  getParent(addr) {
    const idx = addr.lastIndexOf('.');
    return idx === -1 ? null : addr.slice(0, idx);
  },
  isDescendantOrSelf(candidate, root) {
    return candidate === root || candidate.startsWith(root + '.');
  }
};

/* Cross-Browser Image Compression */
function compressImageFile(file, maxDim = 1600, quality = 0.84) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => resolve(file);
      img.onload = () => {
        try {
          const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          canvas.toBlob((blob) => resolve(blob || file), 'image/jpeg', quality);
        } catch {
          resolve(file);
        }
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error('Failed to encode file.'));
    r.readAsDataURL(blob);
  });
}

function dataURLToBlob(dataUrl) {
  const parts = dataUrl.split(',');
  const mimeMatch = parts[0].match(/:(.*?);/);
  const mime = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
  const isBase64 = parts[0].includes(';base64');
  const raw = isBase64 ? atob(parts[1]) : decodeURIComponent(parts[1]);
  const n = raw.length;
  const u8 = new Uint8Array(n);
  for (let i = 0; i < n; i++) u8[i] = raw.charCodeAt(i);
  return new Blob([u8], { type: mime });
}

/* Main Multi-Workspace Engine */
class LabEngine {
  constructor() {
    this.db = new LabDB();
    this.index = new FastLabIndex();
    this.workspaces = new Map(); // wsId -> { id, name, order, presetUrl? }
    this.nodes = new Map();      // node.key -> node
    this.itemCount = 0;
  }

  async init() {
    await this.db.open();
    await this.reloadMemory();
  }

  async reloadMemory() {
    const [allWs, allNodes, allItems] = await Promise.all([
      this.db.getAll('workspaces'),
      this.db.getAll('nodes'),
      this.db.getAll('items')
    ]);
    this.workspaces.clear();
    allWs.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    for (const w of allWs) this.workspaces.set(w.id, w);

    this.nodes.clear();
    this.index.clear();
    for (const n of allNodes) {
      this.nodes.set(n.key, n);
      this.index.upsertNode(n);
    }
    for (const it of allItems) this.index.upsertItem(it);
    this.itemCount = allItems.length;
  }

  getWorkspacesList() {
    return Array.from(this.workspaces.values()).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }

  getWorkspace(wsId) {
    return this.workspaces.get(wsId) || null;
  }

  findWorkspaceByPreset(presetUrl) {
    for (const w of this.workspaces.values()) {
      if (w.presetUrl === presetUrl) return w;
    }
    return null;
  }

  async createWorkspace(name, presetUrl = null) {
    const id = 'ws_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
    const ws = {
      id,
      name: (name || 'My Lab Workspace').trim(),
      order: Date.now(),
      presetUrl: presetUrl || null
    };
    await this.db.put('workspaces', ws);
    this.workspaces.set(id, ws);
    return ws;
  }

  async renameWorkspace(wsId, newName) {
    const ws = this.workspaces.get(wsId);
    if (!ws) return;
    ws.name = newName.trim();
    await this.db.put('workspaces', ws);
  }

  async deleteWorkspace(wsId) {
    const [nodes, items, images, atts] = await Promise.all([
      this.db.getByWorkspace('nodes', wsId),
      this.db.getByWorkspace('items', wsId),
      this.db.getByWorkspace('images', wsId),
      this.db.getByWorkspace('attachments', wsId)
    ]);
    await Promise.all([
      this.db.bulkDel('nodes', nodes.map((n) => n.key)),
      this.db.bulkDel('items', items.map((i) => i.key)),
      this.db.bulkDel('images', images.map((im) => im.id)),
      this.db.bulkDel('attachments', atts.map((a) => a.id)),
      this.db.del('workspaces', wsId)
    ]);
    for (const n of nodes) {
      this.nodes.delete(n.key);
      this.index.removeNode(n.key);
    }
    for (const it of items) {
      this.index.removeItem(it.key);
      this.itemCount = Math.max(0, this.itemCount - 1);
    }
    this.workspaces.delete(wsId);
  }

  getNode(wsId, addr) {
    return this.nodes.get(makeKey(wsId, addr)) || null;
  }

  getPathLabel(wsId, nodeAddr) {
    return AddrUtil.getPathSteps(nodeAddr)
      .map((a) => this.getNode(wsId, a)?.name || a)
      .join(' › ');
  }

  async saveImageBlob(wsId, blob) {
    const id = 'img_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    await this.db.put('images', { id, wsId, blob });
    return id;
  }

  async getImageBlob(id) {
    if (!id) return null;
    const rec = await this.db.get('images', id);
    return rec ? rec.blob : null;
  }

  async saveAttachmentBlob(wsId, fileOrBlob) {
    const id = 'att_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    await this.db.put('attachments', { id, wsId, blob: fileOrBlob });
    return id;
  }

  async getAttachmentBlob(id) {
    if (!id) return null;
    const rec = await this.db.get('attachments', id);
    return rec ? rec.blob : null;
  }

  async deleteAttachmentBlob(id) {
    if (!id) return;
    await this.db.del('attachments', id);
  }

  async createRoot(wsId, name, imageBlob) {
    const imageId = imageBlob ? await this.saveImageBlob(wsId, imageBlob) : null;
    const root = {
      key: makeKey(wsId, '1'),
      wsId,
      addr: '1',
      parentAddr: null,
      name: name || 'Main Building',
      imageId,
      hotspots: [],
      nextChildSeq: 1,
      nextItemSeq: 1
    };
    await this.db.put('nodes', root);
    this.nodes.set(root.key, root);
    this.index.upsertNode(root);
    return root;
  }

  async createChildNodeHotspot(wsId, parentAddr, name, rect, color, imageBlob) {
    const parent = this.getNode(wsId, parentAddr);
    if (!parent) throw new Error('Parent node not found');

    const childAddr = `${parentAddr}.${parent.nextChildSeq++}`;
    const imageId = imageBlob ? await this.saveImageBlob(wsId, imageBlob) : null;

    const child = {
      key: makeKey(wsId, childAddr),
      wsId,
      addr: childAddr,
      parentAddr,
      name,
      imageId,
      hotspots: [],
      nextChildSeq: 1,
      nextItemSeq: 1
    };

    const hs = {
      id: 'hs_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      kind: 'node',
      targetAddr: childAddr,
      label: name,
      color: color || '#3b82f6',
      x: rect.x,
      y: rect.y,
      w: rect.w,
      h: rect.h
    };
    parent.hotspots.push(hs);

    await Promise.all([
      this.db.put('nodes', child),
      this.db.put('nodes', parent)
    ]);
    this.nodes.set(child.key, child);
    this.index.upsertNode(child);
    return { child, hotspot: hs };
  }

  async createItemHotspot(wsId, nodeAddr, itemRecord, rect, color) {
    const parent = this.getNode(wsId, nodeAddr);
    if (!parent) throw new Error('Location not found');

    const hs = {
      id: 'hs_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      kind: 'item',
      targetItemAddr: itemRecord.addr,
      label: itemRecord.name,
      color: color || '#10b981',
      x: rect.x,
      y: rect.y,
      w: rect.w,
      h: rect.h
    };
    parent.hotspots.push(hs);
    await this.db.put('nodes', parent);
    return hs;
  }

  async updateNode(node) {
    await this.db.put('nodes', node);
    this.nodes.set(node.key, node);
    this.index.upsertNode(node);
  }

  async deleteSubtree(wsId, targetAddr) {
    const toDeleteNodes = [];
    const imageIds = new Set();
    const attIds = new Set();
    for (const node of this.nodes.values()) {
      if (node.wsId === wsId && AddrUtil.isDescendantOrSelf(node.addr, targetAddr)) {
        toDeleteNodes.push(node);
        if (node.imageId) imageIds.add(node.imageId);
      }
    }

    const parentAddr = AddrUtil.getParent(targetAddr);
    if (parentAddr) {
      const parent = this.getNode(wsId, parentAddr);
      if (parent) {
        parent.hotspots = parent.hotspots.filter((h) => !(h.kind !== 'item' && h.targetAddr === targetAddr));
        await this.db.put('nodes', parent);
      }
    }

    for (const node of toDeleteNodes) {
      const items = await this.db.getItemsByNodeKey(node.key);
      for (const it of items) {
        if (Array.isArray(it.attachments)) {
          for (const a of it.attachments) attIds.add(a.id);
        }
        await this.db.del('items', it.key);
        this.index.removeItem(it.key);
        this.itemCount = Math.max(0, this.itemCount - 1);
      }
      await this.db.del('nodes', node.key);
      this.nodes.delete(node.key);
      this.index.removeNode(node.key);
    }
    for (const imgId of imageIds) await this.db.del('images', imgId);
    for (const aId of attIds) await this.db.del('attachments', aId);
  }

  async getItem(wsId, itemAddr) {
    return this.db.get('items', makeKey(wsId, itemAddr));
  }

  async saveItem(wsId, nodeAddr, itemData, existingAddr = null) {
    const node = this.getNode(wsId, nodeAddr);
    if (!node) throw new Error('Container location not found');

    let addr = existingAddr;
    let isNew = false;
    if (!addr) {
      addr = `${nodeAddr}.${node.nextItemSeq++}`;
      isNew = true;
      await this.db.put('nodes', node);
    }

    const record = {
      key: makeKey(wsId, addr),
      wsId,
      nodeKey: makeKey(wsId, nodeAddr),
      addr,
      nodeAddr,
      name: itemData.name.trim(),
      category: itemData.category || 'Culture',
      notes: (itemData.notes || '').trim(),
      fields: (itemData.fields || []).filter((f) => f.k.trim() || f.v.trim()),
      attachments: Array.isArray(itemData.attachments) ? itemData.attachments : [],
      updatedAt: Date.now()
    };

    await this.db.put('items', record);
    this.index.upsertItem(record);
    if (isNew) this.itemCount++;

    let changedHs = false;
    for (const hs of node.hotspots) {
      if (hs.kind === 'item' && hs.targetItemAddr === addr && hs.label !== record.name) {
        hs.label = record.name;
        changedHs = true;
      }
    }
    if (changedHs) await this.db.put('nodes', node);

    return record;
  }

  async deleteItem(wsId, nodeAddr, itemAddr) {
    const key = makeKey(wsId, itemAddr);
    const existing = await this.db.get('items', key);
    if (existing && Array.isArray(existing.attachments)) {
      for (const a of existing.attachments) {
        await this.db.del('attachments', a.id);
      }
    }
    await this.db.del('items', key);
    this.index.removeItem(key);
    this.itemCount = Math.max(0, this.itemCount - 1);

    const node = this.getNode(wsId, nodeAddr);
    if (node) {
      const before = node.hotspots.length;
      node.hotspots = node.hotspots.filter((h) => !(h.kind === 'item' && h.targetItemAddr === itemAddr));
      if (node.hotspots.length !== before) {
        await this.db.put('nodes', node);
      }
    }
  }

  /* Export a single workspace (including all images and item attachments) */
  async exportWorkspaceJSON(wsId) {
    const ws = this.workspaces.get(wsId);
    if (!ws) throw new Error('Workspace not found.');
    const [nodes, items, images, atts] = await Promise.all([
      this.db.getByWorkspace('nodes', wsId),
      this.db.getByWorkspace('items', wsId),
      this.db.getByWorkspace('images', wsId),
      this.db.getByWorkspace('attachments', wsId)
    ]);

    const serializedImages = [];
    for (const img of images) {
      serializedImages.push({ id: img.id, dataUrl: await blobToDataURL(img.blob) });
    }
    const serializedAtts = [];
    for (const a of atts) {
      serializedAtts.push({ id: a.id, dataUrl: await blobToDataURL(a.blob) });
    }

    return JSON.stringify({
      format: 'LabMap-JSON',
      version: 5,
      workspaceName: ws.name,
      exportedAt: new Date().toISOString(),
      nodes: nodes.map(({ key, wsId: _w, ...rest }) => rest),
      items: items.map(({ key, wsId: _w, nodeKey, ...rest }) => rest),
      images: serializedImages,
      attachments: serializedAtts
    });
  }

  /* ALWAYS imports into a NEW workspace — NEVER deletes or overwrites existing workspaces */
  async importJSONAsNewWorkspace(parsed, fallbackName = 'Imported Map', presetUrl = null) {
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('Invalid JSON structure.');
    }
    const data = parsed.format === 'LabMap-Bundle' && Array.isArray(parsed.spaces) && parsed.spaces.length
      ? parsed.spaces[0]
      : parsed;

    if (!Array.isArray(data.nodes) || !Array.isArray(data.items)) {
      throw new Error('Invalid LabMap JSON: missing nodes or items.');
    }

    const rootNode = data.nodes.find((n) => n.addr === '1');
    const wsName = data.workspaceName || data.spaceName || fallbackName || rootNode?.name || 'Imported Map';
    const ws = await this.createWorkspace(wsName, presetUrl);

    // Remap image & attachment IDs so workspaces never collide
    const imgIdMap = new Map();
    const imgRecords = [];
    if (Array.isArray(data.images)) {
      for (const im of data.images) {
        if (im.id && im.dataUrl) {
          const newId = `${ws.id}_${im.id}`;
          imgIdMap.set(im.id, newId);
          imgRecords.push({ id: newId, wsId: ws.id, blob: dataURLToBlob(im.dataUrl) });
        }
      }
    }

    const attIdMap = new Map();
    const attRecords = [];
    if (Array.isArray(data.attachments)) {
      for (const a of data.attachments) {
        if (a.id && a.dataUrl) {
          const newId = `${ws.id}_${a.id}`;
          attIdMap.set(a.id, newId);
          attRecords.push({ id: newId, wsId: ws.id, blob: dataURLToBlob(a.dataUrl) });
        }
      }
    }

    const nodeRecords = data.nodes.map((n) => ({
      ...n,
      key: makeKey(ws.id, n.addr),
      wsId: ws.id,
      imageId: n.imageId ? (imgIdMap.get(n.imageId) || null) : null,
      hotspots: (n.hotspots || []).map((h) => ({ kind: h.kind || 'node', ...h }))
    }));

    const itemRecords = data.items.map((it) => ({
      ...it,
      key: makeKey(ws.id, it.addr),
      wsId: ws.id,
      nodeKey: makeKey(ws.id, it.nodeAddr),
      notes: it.notes || '',
      attachments: Array.isArray(it.attachments)
        ? it.attachments.map((a) => ({ ...a, id: attIdMap.get(a.id) || a.id }))
        : []
    }));

    await this.db.bulkPut('images', imgRecords);
    await this.db.bulkPut('attachments', attRecords);
    await this.db.bulkPut('nodes', nodeRecords);
    await this.db.bulkPut('items', itemRecords);
    await this.reloadMemory();
    return ws;
  }

  async seedScaleBenchmark(wsId, count = 10000) {
    const wsNodes = Array.from(this.nodes.values()).filter((n) => n.wsId === wsId);
    if (!wsNodes.length) throw new Error('Upload a starting photo in this workspace first.');

    const strains = ['E. coli DH5a', 'E. coli BL21(DE3)', 'S. cerevisiae BY4741', 'M13-Fwd Primer', 'T7-Rev Primer', 'GAPDH-qPCR Primer', 'HeLa-GFP'];
    const chems = ['Ethanol 99.9%', 'Methanol HPLC', 'DMSO Molecular', 'Sodium Chloride', 'Tris-HCl pH 8.0', 'Ampicillin Stock', 'Kanamycin 50mg/mL'];
    const media = ['LB + Amp', 'LB + Kan', 'YPD', '100 uM TE Buffer', 'M9 Minimal', 'SOC'];
    const hazards = ['None', 'Flammable', 'Irritant', 'Corrosive', 'BSL-1', 'BSL-2'];

    const batch = [];
    for (let i = 0; i < count; i++) {
      const node = wsNodes[i % wsNodes.length];
      const isCulture = i % 2 === 0;
      const addr = `${node.addr}.${node.nextItemSeq++}`;
      const record = isCulture
        ? {
            key: makeKey(wsId, addr),
            wsId,
            nodeKey: node.key,
            addr,
            nodeAddr: node.addr,
            name: `${strains[i % strains.length]} #${i + 1}`,
            category: i % 4 === 0 ? 'Primer' : 'Culture',
            notes: '',
            fields: [
              { k: 'Buffer/Media', v: media[i % media.length] },
              { k: 'Temp', v: i % 3 === 0 ? '-80C' : '-20C' },
              { k: 'Slot', v: `${String.fromCharCode(65 + (i % 8))}${(i % 12) + 1}` }
            ],
            attachments: [],
            updatedAt: Date.now()
          }
        : {
            key: makeKey(wsId, addr),
            wsId,
            nodeKey: node.key,
            addr,
            nodeAddr: node.addr,
            name: `${chems[i % chems.length]} Lot-${1000 + i}`,
            category: 'Chemical',
            notes: '',
            fields: [
              { k: 'CAS', v: `${60 + (i % 40)}-${10 + (i % 80)}-${i % 9}` },
              { k: 'Volume', v: `${50 * ((i % 10) + 1)} mL` },
              { k: 'Hazard', v: hazards[i % hazards.length] }
            ],
            attachments: [],
            updatedAt: Date.now()
          };
      batch.push(record);
      this.index.upsertItem(record);
    }

    await this.db.bulkPut('nodes', wsNodes);
    await this.db.bulkPut('items', batch);
    this.itemCount += batch.length;
  }
}

window.LabEngine = LabEngine;
window.AddrUtil = AddrUtil;
window.compressImageFile = compressImageFile;
