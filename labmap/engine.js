/* LabMap Engine v3: Clean IndexedDB (with Memory Fallback) + IP-Address Tree + Direct Item Hotspots + Fast Inverted Search */

const DB_NAME = 'LabMapDB_v3';
const DB_VERSION = 1;

class LabDB {
  constructor() {
    this.db = null;
    this.memoryFallback = false;
    this.mem = { nodes: new Map(), items: new Map(), images: new Map() };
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
          if (!db.objectStoreNames.contains('nodes')) {
            const ns = db.createObjectStore('nodes', { keyPath: 'addr' });
            ns.createIndex('parentAddr', 'parentAddr', { unique: false });
          }
          if (!db.objectStoreNames.contains('items')) {
            const is = db.createObjectStore('items', { keyPath: 'addr' });
            is.createIndex('nodeAddr', 'nodeAddr', { unique: false });
          }
          if (!db.objectStoreNames.contains('images')) {
            db.createObjectStore('images', { keyPath: 'id' });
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
    return store === 'images' ? 'id' : 'addr';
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

  async getItemsByNode(nodeAddr) {
    if (this.memoryFallback) {
      return Array.from(this.mem.items.values()).filter((i) => i.nodeAddr === nodeAddr);
    }
    const idx = this.tx('items').objectStore('items').index('nodeAddr');
    return this.reqToPromise(idx.getAll(nodeAddr));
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

  async clearAll() {
    if (this.memoryFallback) {
      this.mem.nodes.clear();
      this.mem.items.clear();
      this.mem.images.clear();
      return;
    }
    return new Promise((resolve, reject) => {
      const t = this.tx(['nodes', 'items', 'images'], 'readwrite');
      t.objectStore('nodes').clear();
      t.objectStore('items').clear();
      t.objectStore('images').clear();
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    });
  }
}

/* Fast In-Memory Inverted Token + Sorted Prefix Search Index */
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
    const docKey = `node::${node.addr}`;
    const tokens = new Set();
    const addStr = (s) => {
      for (const t of FastLabIndex.tokenize(s)) tokens.add(t);
    };
    addStr(node.name);
    addStr(node.addr);
    this._indexDoc(docKey, tokens, {
      docKey,
      docType: 'node',
      addr: node.addr,
      nodeAddr: node.addr,
      name: node.name,
      category: 'Area / Location',
      preview: node.parentAddr ? 'Sub-location' : 'Root Location'
    });
  }

  removeNode(addr) {
    this.remove(`node::${addr}`);
  }

  upsertItem(item) {
    const docKey = `item::${item.addr}`;
    const tokens = new Set();
    const addStr = (s) => {
      for (const t of FastLabIndex.tokenize(s)) tokens.add(t);
    };

    addStr(item.name);
    addStr(item.category);
    addStr(item.addr);
    const previewParts = [];
    if (Array.isArray(item.fields)) {
      for (const f of item.fields) {
        addStr(f.k);
        addStr(f.v);
        if (previewParts.length < 4 && f.k && f.v) {
          previewParts.push(`${f.k}: ${f.v}`);
        }
      }
    }

    this._indexDoc(docKey, tokens, {
      docKey,
      docType: 'item',
      addr: item.addr,
      nodeAddr: item.nodeAddr,
      name: item.name,
      category: item.category || 'Item',
      preview: previewParts.join(' · ')
    });
  }

  removeItem(addr) {
    this.remove(`item::${addr}`);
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
        for (const addr of set) hits.add(addr);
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
        for (const addr of small) {
          if (big.has(addr)) next.add(addr);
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
    r.onerror = () => reject(new Error('Failed to encode image.'));
    r.readAsDataURL(blob);
  });
}

function dataURLToBlob(dataUrl) {
  const parts = dataUrl.split(',');
  const mimeMatch = parts[0].match(/:(.*?);/);
  const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
  const isBase64 = parts[0].includes(';base64');
  const raw = isBase64 ? atob(parts[1]) : decodeURIComponent(parts[1]);
  const n = raw.length;
  const u8 = new Uint8Array(n);
  for (let i = 0; i < n; i++) u8[i] = raw.charCodeAt(i);
  return new Blob([u8], { type: mime });
}

/* Main Engine Facade */
class LabEngine {
  constructor() {
    this.db = new LabDB();
    this.index = new FastLabIndex();
    this.nodes = new Map();
    this.itemCount = 0;
  }

  async init() {
    await this.db.open();
    await this.reloadMemory();
  }

  async reloadMemory() {
    const [allNodes, allItems] = await Promise.all([
      this.db.getAll('nodes'),
      this.db.getAll('items')
    ]);
    this.nodes.clear();
    this.index.clear();
    for (const n of allNodes) {
      this.nodes.set(n.addr, n);
      this.index.upsertNode(n);
    }
    for (const it of allItems) this.index.upsertItem(it);
    this.itemCount = allItems.length;
  }

  getNode(addr) {
    return this.nodes.get(addr) || null;
  }

  getPathLabel(nodeAddr) {
    return AddrUtil.getPathSteps(nodeAddr)
      .map((a) => this.nodes.get(a)?.name || a)
      .join(' › ');
  }

  async saveImageBlob(blob) {
    const id = 'img_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    await this.db.put('images', { id, blob });
    return id;
  }

  async getImageBlob(id) {
    if (!id) return null;
    const rec = await this.db.get('images', id);
    return rec ? rec.blob : null;
  }

  async createRoot(name, imageBlob) {
    const imageId = imageBlob ? await this.saveImageBlob(imageBlob) : null;
    const root = {
      addr: '1',
      parentAddr: null,
      name: name || 'Main Building',
      imageId,
      hotspots: [],
      nextChildSeq: 1,
      nextItemSeq: 1
    };
    await this.db.put('nodes', root);
    this.nodes.set('1', root);
    this.index.upsertNode(root);
    return root;
  }

  async createChildNodeHotspot(parentAddr, name, rect, color, imageBlob) {
    const parent = this.nodes.get(parentAddr);
    if (!parent) throw new Error('Parent node not found');

    const childAddr = `${parentAddr}.${parent.nextChildSeq++}`;
    const imageId = imageBlob ? await this.saveImageBlob(imageBlob) : null;

    const child = {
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
    this.nodes.set(childAddr, child);
    this.index.upsertNode(child);
    return { child, hotspot: hs };
  }

  async createItemHotspot(nodeAddr, itemRecord, rect, color) {
    const parent = this.nodes.get(nodeAddr);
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
    this.nodes.set(node.addr, node);
    this.index.upsertNode(node);
  }

  async deleteSubtree(targetAddr) {
    const toDeleteNodes = [];
    const imageIds = new Set();
    for (const [addr, node] of this.nodes.entries()) {
      if (AddrUtil.isDescendantOrSelf(addr, targetAddr)) {
        toDeleteNodes.push(addr);
        if (node.imageId) imageIds.add(node.imageId);
      }
    }

    const parentAddr = AddrUtil.getParent(targetAddr);
    if (parentAddr && this.nodes.has(parentAddr)) {
      const parent = this.nodes.get(parentAddr);
      parent.hotspots = parent.hotspots.filter((h) => !(h.kind !== 'item' && h.targetAddr === targetAddr));
      await this.db.put('nodes', parent);
    }

    for (const nAddr of toDeleteNodes) {
      const items = await this.db.getItemsByNode(nAddr);
      for (const it of items) {
        await this.db.del('items', it.addr);
        this.index.removeItem(it.addr);
        this.itemCount = Math.max(0, this.itemCount - 1);
      }
      await this.db.del('nodes', nAddr);
      this.nodes.delete(nAddr);
      this.index.removeNode(nAddr);
    }
    for (const imgId of imageIds) {
      await this.db.del('images', imgId);
    }
  }

  async getItem(itemAddr) {
    return this.db.get('items', itemAddr);
  }

  async saveItem(nodeAddr, itemData, existingAddr = null) {
    const node = this.nodes.get(nodeAddr);
    if (!node) throw new Error('Container location not found');

    let addr = existingAddr;
    let isNew = false;
    if (!addr) {
      addr = `${nodeAddr}.${node.nextItemSeq++}`;
      isNew = true;
      await this.db.put('nodes', node);
    }

    const record = {
      addr,
      nodeAddr,
      name: itemData.name.trim(),
      category: itemData.category || 'Culture',
      fields: (itemData.fields || []).filter((f) => f.k.trim() || f.v.trim()),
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

  async deleteItem(nodeAddr, itemAddr) {
    await this.db.del('items', itemAddr);
    this.index.removeItem(itemAddr);
    this.itemCount = Math.max(0, this.itemCount - 1);

    const node = this.nodes.get(nodeAddr);
    if (node) {
      const before = node.hotspots.length;
      node.hotspots = node.hotspots.filter((h) => !(h.kind === 'item' && h.targetItemAddr === itemAddr));
      if (node.hotspots.length !== before) {
        await this.db.put('nodes', node);
      }
    }
  }

  async exportJSON() {
    const [nodes, items, images] = await Promise.all([
      this.db.getAll('nodes'),
      this.db.getAll('items'),
      this.db.getAll('images')
    ]);
    const serializedImages = [];
    for (const img of images) {
      serializedImages.push({
        id: img.id,
        dataUrl: await blobToDataURL(img.blob)
      });
    }
    return JSON.stringify({
      format: 'LabMap-JSON',
      version: 3,
      exportedAt: new Date().toISOString(),
      nodes,
      items,
      images: serializedImages
    });
  }

  async importJSONObject(parsed) {
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('Invalid JSON structure.');
    }
    // Support v1, v2, v3, or first space of a v2 bundle
    const data = parsed.format === 'LabMap-Bundle' && Array.isArray(parsed.spaces) && parsed.spaces.length
      ? parsed.spaces[0]
      : parsed;

    if (!Array.isArray(data.nodes) || !Array.isArray(data.items)) {
      throw new Error('Invalid LabMap JSON: missing nodes or items.');
    }

    await this.db.clearAll();
    const imgRecords = [];
    if (Array.isArray(data.images)) {
      for (const im of data.images) {
        if (im.id && im.dataUrl) {
          imgRecords.push({ id: im.id, blob: dataURLToBlob(im.dataUrl) });
        }
      }
    }
    const normalizedNodes = data.nodes.map((n) => ({
      ...n,
      hotspots: (n.hotspots || []).map((h) => ({ kind: h.kind || 'node', ...h }))
    }));

    await this.db.bulkPut('images', imgRecords);
    await this.db.bulkPut('nodes', normalizedNodes);
    await this.db.bulkPut('items', data.items);
    await this.reloadMemory();
  }

  async seedScaleBenchmark(count = 10000) {
    const nodeAddrs = Array.from(this.nodes.keys());
    if (!nodeAddrs.length) throw new Error('Create or load at least one location first.');

    const strains = ['E. coli DH5a', 'E. coli BL21(DE3)', 'S. cerevisiae BY4741', 'M13-Fwd Primer', 'T7-Rev Primer', 'GAPDH-qPCR Primer', 'HeLa-GFP'];
    const chems = ['Ethanol 99.9%', 'Methanol HPLC', 'DMSO Molecular', 'Sodium Chloride', 'Tris-HCl pH 8.0', 'Ampicillin Stock', 'Kanamycin 50mg/mL'];
    const media = ['LB + Amp', 'LB + Kan', 'YPD', '100 uM TE Buffer', 'M9 Minimal', 'SOC'];
    const hazards = ['None', 'Flammable', 'Irritant', 'Corrosive', 'BSL-1', 'BSL-2'];

    const batch = [];
    for (let i = 0; i < count; i++) {
      const nAddr = nodeAddrs[i % nodeAddrs.length];
      const node = this.nodes.get(nAddr);
      const isCulture = i % 2 === 0;
      const addr = `${nAddr}.${node.nextItemSeq++}`;
      const record = isCulture
        ? {
            addr,
            nodeAddr: nAddr,
            name: `${strains[i % strains.length]} #${i + 1}`,
            category: i % 4 === 0 ? 'Primer' : 'Culture',
            fields: [
              { k: 'Buffer/Media', v: media[i % media.length] },
              { k: 'Temp', v: i % 3 === 0 ? '-80C' : '-20C' },
              { k: 'Slot', v: `${String.fromCharCode(65 + (i % 8))}${(i % 12) + 1}` }
            ],
            updatedAt: Date.now()
          }
        : {
            addr,
            nodeAddr: nAddr,
            name: `${chems[i % chems.length]} Lot-${1000 + i}`,
            category: 'Chemical',
            fields: [
              { k: 'CAS', v: `${60 + (i % 40)}-${10 + (i % 80)}-${i % 9}` },
              { k: 'Volume', v: `${50 * ((i % 10) + 1)} mL` },
              { k: 'Hazard', v: hazards[i % hazards.length] }
            ],
            updatedAt: Date.now()
          };
      batch.push(record);
      this.index.upsertItem(record);
    }

    await this.db.bulkPut('nodes', Array.from(this.nodes.values()));
    await this.db.bulkPut('items', batch);
    this.itemCount += batch.length;
  }
}

window.LabEngine = LabEngine;
window.AddrUtil = AddrUtil;
window.compressImageFile = compressImageFile;
