/* LabMap Engine: Normalized IndexedDB + Dotted IP-Address Tree + Fast Inverted Prefix Search */

const DB_NAME = 'LabMapDB_v1';
const DB_VERSION = 1;

class LabDB {
  constructor() {
    this.db = null;
  }

  open() {
    if (this.db) return Promise.resolve(this.db);
    return new Promise((resolve, reject) => {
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
          is.createIndex('category', 'category', { unique: false });
        }
        if (!db.objectStoreNames.contains('images')) {
          db.createObjectStore('images', { keyPath: 'id' });
        }
      };
      req.onsuccess = () => { this.db = req.result; resolve(this.db); };
      req.onerror = () => reject(req.error);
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

  async getAll(store) {
    return this.reqToPromise(this.tx(store).objectStore(store).getAll());
  }

  async get(store, key) {
    return this.reqToPromise(this.tx(store).objectStore(store).get(key));
  }

  async put(store, value) {
    return this.reqToPromise(this.tx(store, 'readwrite').objectStore(store).put(value));
  }

  async del(store, key) {
    return this.reqToPromise(this.tx(store, 'readwrite').objectStore(store).delete(key));
  }

  async getItemsByNode(nodeAddr) {
    const idx = this.tx('items').objectStore('items').index('nodeAddr');
    return this.reqToPromise(idx.getAll(nodeAddr));
  }

  async bulkPut(store, records) {
    if (!records.length) return;
    return new Promise((resolve, reject) => {
      const t = this.tx(store, 'readwrite');
      const os = t.objectStore(store);
      for (const r of records) os.put(r);
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    });
  }

  async clearAll() {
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
    this.tokenMap = new Map();     // token -> Set<addr>
    this.docTokens = new Map();    // addr -> Set<token>
    this.docs = new Map();         // addr -> lightweight metadata { addr, nodeAddr, name, category, preview }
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

  upsertItem(item) {
    this.remove(item.addr);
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

    for (const tok of tokens) {
      let set = this.tokenMap.get(tok);
      if (!set) {
        set = new Set();
        this.tokenMap.set(tok, set);
        this.dirtySort = true;
      }
      set.add(item.addr);
    }

    this.docTokens.set(item.addr, tokens);
    this.docs.set(item.addr, {
      addr: item.addr,
      nodeAddr: item.nodeAddr,
      name: item.name,
      category: item.category || 'Item',
      preview: previewParts.join(' · ')
    });
  }

  remove(addr) {
    const oldTokens = this.docTokens.get(addr);
    if (oldTokens) {
      for (const tok of oldTokens) {
        const set = this.tokenMap.get(tok);
        if (set) {
          set.delete(addr);
          if (set.size === 0) {
            this.tokenMap.delete(tok);
            this.dirtySort = true;
          }
        }
      }
      this.docTokens.delete(addr);
    }
    this.docs.delete(addr);
  }

  ensureSorted() {
    if (!this.dirtySort) return;
    this.sortedTokens = Array.from(this.tokenMap.keys()).sort();
    this.dirtySort = false;
  }

  /* Binary search for all tokens starting with prefix */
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
      if (++scannedTokens > 250) break; // guard against ultra-short single-char explosion
    }
    return hits;
  }

  search(query, limit = 50) {
    const t0 = performance.now();
    const terms = FastLabIndex.tokenize(query);
    if (!terms.length) return { results: [], total: 0, ms: 0 };

    // Intersect candidate sets, starting from rarest/longest term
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
    const results = [];
    for (const addr of currentSet) {
      const doc = this.docs.get(addr);
      if (doc) results.push(doc);
      if (results.length >= limit) break;
    }

    return { results, total, ms: +(performance.now() - t0).toFixed(2) };
  }
}

/* Address Utilities */
const AddrUtil = {
  // "1.2.9" -> ["1", "1.2", "1.2.9"]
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

/* Image Compression Helper (Canvas -> WebP/JPEG Blob) */
async function compressImageFile(file, maxDim = 1600, quality = 0.82) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();

  return new Promise((resolve) => {
    canvas.toBlob(
      (blob) => resolve(blob),
      'image/webp',
      quality
    );
  });
}

function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

async function dataURLToBlob(dataUrl) {
  const res = await fetch(dataUrl);
  return res.blob();
}

/* Main Facade combining DB, Node Map, Search Index, and JSON I/O */
class LabEngine {
  constructor() {
    this.db = new LabDB();
    this.index = new FastLabIndex();
    this.nodes = new Map(); // addr -> node metadata (lightweight)
    this.itemCount = 0;
  }

  async init() {
    await this.db.open();
    const [allNodes, allItems] = await Promise.all([
      this.db.getAll('nodes'),
      this.db.getAll('items')
    ]);
    this.nodes.clear();
    for (const n of allNodes) this.nodes.set(n.addr, n);

    this.index.clear();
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
    return root;
  }

  async createChildNode(parentAddr, name, rect, color, imageBlob) {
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
    return { child, hotspot: hs };
  }

  async updateNode(node) {
    await this.db.put('nodes', node);
    this.nodes.set(node.addr, node);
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

    // Remove hotspot reference from parent
    const parentAddr = AddrUtil.getParent(targetAddr);
    if (parentAddr && this.nodes.has(parentAddr)) {
      const parent = this.nodes.get(parentAddr);
      parent.hotspots = parent.hotspots.filter((h) => h.targetAddr !== targetAddr);
      await this.db.put('nodes', parent);
    }

    // Delete items in all removed nodes
    for (const nAddr of toDeleteNodes) {
      const items = await this.db.getItemsByNode(nAddr);
      for (const it of items) {
        await this.db.del('items', it.addr);
        this.index.remove(it.addr);
        this.itemCount--;
      }
      await this.db.del('nodes', nAddr);
      this.nodes.delete(nAddr);
    }
    for (const imgId of imageIds) {
      await this.db.del('images', imgId);
    }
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
    return record;
  }

  async deleteItem(itemAddr) {
    await this.db.del('items', itemAddr);
    this.index.remove(itemAddr);
    this.itemCount = Math.max(0, this.itemCount - 1);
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
      version: 1,
      exportedAt: new Date().toISOString(),
      nodes,
      items,
      images: serializedImages
    });
  }

  async importJSON(jsonText) {
    const parsed = JSON.parse(jsonText);
    if (!parsed || !Array.isArray(parsed.nodes) || !Array.isArray(parsed.items)) {
      throw new Error('Invalid LabMap JSON format.');
    }
    await this.db.clearAll();
    const imgRecords = [];
    if (Array.isArray(parsed.images)) {
      for (const im of parsed.images) {
        if (im.id && im.dataUrl) {
          imgRecords.push({ id: im.id, blob: await dataURLToBlob(im.dataUrl) });
        }
      }
    }
    await this.db.bulkPut('images', imgRecords);
    await this.db.bulkPut('nodes', parsed.nodes);
    await this.db.bulkPut('items', parsed.items);
    await this.init();
  }

  /* Benchmark: seed 10,000 synthetic lab items across existing locations */
  async seedScaleBenchmark(count = 10000) {
    const nodeAddrs = Array.from(this.nodes.keys());
    if (!nodeAddrs.length) throw new Error('Create at least one location first.');

    const strains = ['E. coli DH5a', 'E. coli BL21(DE3)', 'S. cerevisiae BY4741', 'B. subtilis 168', 'P. putida KT2440', 'HeLa-GFP', 'HEK293T'];
    const chems = ['Ethanol 99.9%', 'Methanol HPLC', 'DMSO Molecular', 'Sodium Chloride', 'Tris-HCl pH 8.0', 'Ampicillin Stock', 'Kanamycin 50mg/mL', 'IPTG 1M'];
    const media = ['LB + Amp', 'LB + Kan', 'YPD', 'DMEM + 10% FBS', 'M9 Minimal', 'SOC'];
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
            category: 'Culture',
            fields: [
              { k: 'Media', v: media[i % media.length] },
              { k: 'Passage', v: `P${(i % 12) + 1}` },
              { k: 'Temp', v: i % 3 === 0 ? '-80C' : '4C' },
              { k: 'BoxSlot', v: `${String.fromCharCode(65 + (i % 8))}${(i % 12) + 1}` }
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
              { k: 'Hazard', v: hazards[i % hazards.length] },
              { k: 'Expiry', v: `202${7 + (i % 4)}-0${(i % 9) + 1}` }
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