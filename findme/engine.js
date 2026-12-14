/* FindMe Engine: Multi-Workspace Safe IndexedDB + Attachments + Notes + Area/Item Search + Pure-JS Excel/CSV Parser */

const DB_NAME = 'FindMeDB_v1';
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
      for (const att of item.attachments) addStr(att.name);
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

/* ==================== PURE-JS ZERO-DEPENDENCY EXCEL (.xlsx) & CSV PARSER ==================== */
const SpreadsheetParser = {
  async parseFile(file) {
    const name = (file.name || '').toLowerCase();
    if (name.endsWith('.csv') || name.endsWith('.tsv') || file.type === 'text/csv') {
      const text = await file.text();
      const delim = name.endsWith('.tsv') ? '\t' : ',';
      const rows = this.parseDelimited(text, delim);
      return [{ name: 'Sheet1', rows }];
    }
    if (name.endsWith('.xlsx')) {
      const buf = await file.arrayBuffer();
      return this.parseXlsx(buf);
    }
    throw new Error('Please upload an .xlsx (Excel) or .csv file.');
  },

  parseDelimited(text, delim = ',') {
    const rows = [];
    let row = [];
    let val = '';
    let inQuotes = false;
    const s = text.replace(/^\uFEFF/, '');
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (inQuotes) {
        if (ch === '"' && s[i + 1] === '"') {
          val += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          val += ch;
        }
      } else {
        if (ch === '"') {
          inQuotes = true;
        } else if (ch === delim) {
          row.push(val.trim());
          val = '';
        } else if (ch === '\n' || ch === '\r') {
          if (ch === '\r' && s[i + 1] === '\n') i++;
          row.push(val.trim());
          if (row.some((c) => c !== '')) rows.push(row);
          row = [];
          val = '';
        } else {
          val += ch;
        }
      }
    }
    row.push(val.trim());
    if (row.some((c) => c !== '')) rows.push(row);
    return rows;
  },

  async inflateRaw(u8) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('Your browser does not support native .xlsx decompression. Please save the Excel file as .csv and upload it.');
    }
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    writer.write(u8);
    writer.close();
    const res = new Response(ds.readable);
    return new Uint8Array(await res.arrayBuffer());
  },

  async unzipEntries(arrayBuffer) {
    const view = new DataView(arrayBuffer);
    const u8 = new Uint8Array(arrayBuffer);
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd === -1) throw new Error('Invalid .xlsx file (not a valid ZIP archive).');

    const cdCount = view.getUint16(eocd + 10, true);
    let offset = view.getUint32(eocd + 16, true);
    const dec = new TextDecoder('utf-8');
    const files = new Map();

    for (let i = 0; i < cdCount; i++) {
      if (view.getUint32(offset, true) !== 0x02014b50) break;
      const method = view.getUint16(offset + 10, true);
      const compSize = view.getUint32(offset + 20, true);
      const nameLen = view.getUint16(offset + 28, true);
      const extraLen = view.getUint16(offset + 30, true);
      const commentLen = view.getUint16(offset + 32, true);
      const localHeaderOffset = view.getUint32(offset + 42, true);
      const entryName = dec.decode(u8.subarray(offset + 46, offset + 46 + nameLen));
      offset += 46 + nameLen + extraLen + commentLen;

      if (entryName.endsWith('/')) continue;
      const lhNameLen = view.getUint16(localHeaderOffset + 26, true);
      const lhExtraLen = view.getUint16(localHeaderOffset + 28, true);
      const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
      const compData = u8.subarray(dataStart, dataStart + compSize);

      files.set(entryName, { method, compData });
    }
    return files;
  },

  async readZipText(entries, path) {
    const e = entries.get(path);
    if (!e) return null;
    let raw;
    if (e.method === 0) raw = e.compData;
    else if (e.method === 8) raw = await this.inflateRaw(e.compData);
    else throw new Error(`Unsupported ZIP compression method (${e.method}) in .xlsx.`);
    return new TextDecoder('utf-8').decode(raw);
  },

  colLettersToIndex(letters) {
    let idx = 0;
    for (let i = 0; i < letters.length; i++) {
      idx = idx * 26 + (letters.charCodeAt(i) - 64);
    }
    return idx - 1;
  },

  async parseXlsx(arrayBuffer) {
    const entries = await this.unzipEntries(arrayBuffer);
    const parser = new DOMParser();

    const sharedStrings = [];
    const ssXml = await this.readZipText(entries, 'xl/sharedStrings.xml');
    if (ssXml) {
      const doc = parser.parseFromString(ssXml, 'application/xml');
      const sis = doc.getElementsByTagName('si');
      for (let i = 0; i < sis.length; i++) {
        const ts = sis[i].getElementsByTagName('t');
        let txt = '';
        for (let j = 0; j < ts.length; j++) txt += ts[j].textContent || '';
        sharedStrings.push(txt);
      }
    }

    const wbXml = await this.readZipText(entries, 'xl/workbook.xml');
    const relsXml = await this.readZipText(entries, 'xl/_rels/workbook.xml.rels');
    const rIdToTarget = new Map();
    if (relsXml) {
      const rdoc = parser.parseFromString(relsXml, 'application/xml');
      const rels = rdoc.getElementsByTagName('Relationship');
      for (let i = 0; i < rels.length; i++) {
        const id = rels[i].getAttribute('Id');
        let target = rels[i].getAttribute('Target') || '';
        target = target.replace(/^\/+/, '');
        if (!target.startsWith('xl/')) target = 'xl/' + target;
        rIdToTarget.set(id, target);
      }
    }

    const sheetSpecs = [];
    if (wbXml) {
      const wdoc = parser.parseFromString(wbXml, 'application/xml');
      const sheets = wdoc.getElementsByTagName('sheet');
      for (let i = 0; i < sheets.length; i++) {
        const name = sheets[i].getAttribute('name') || `Sheet${i + 1}`;
        const rId = sheets[i].getAttribute('r:id') || sheets[i].getAttribute('id');
        const path = rIdToTarget.get(rId) || `xl/worksheets/sheet${i + 1}.xml`;
        sheetSpecs.push({ name, path });
      }
    }
    if (!sheetSpecs.length) {
      sheetSpecs.push({ name: 'Sheet1', path: 'xl/worksheets/sheet1.xml' });
    }

    const resultSheets = [];
    for (const spec of sheetSpecs) {
      const xml = await this.readZipText(entries, spec.path);
      if (!xml) continue;
      const doc = parser.parseFromString(xml, 'application/xml');
      const rowEls = doc.getElementsByTagName('row');
      const rows = [];

      for (let r = 0; r < rowEls.length; r++) {
        const cells = rowEls[r].getElementsByTagName('c');
        const rowArr = [];
        let fallbackCol = 0;

        for (let c = 0; c < cells.length; c++) {
          const cell = cells[c];
          const ref = cell.getAttribute('r') || '';
          const m = ref.match(/^([A-Z]+)/i);
          const colIdx = m ? this.colLettersToIndex(m[1].toUpperCase()) : fallbackCol;
          fallbackCol = colIdx + 1;

          const t = cell.getAttribute('t');
          let value = '';
          if (t === 's') {
            const vEl = cell.getElementsByTagName('v')[0];
            const idx = vEl ? parseInt(vEl.textContent, 10) : -1;
            value = idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : '';
          } else if (t === 'inlineStr') {
            const ts = cell.getElementsByTagName('t');
            for (let k = 0; k < ts.length; k++) value += ts[k].textContent || '';
          } else if (t === 'b') {
            const vEl = cell.getElementsByTagName('v')[0];
            value = vEl && vEl.textContent === '1' ? 'TRUE' : 'FALSE';
          } else {
            const vEl = cell.getElementsByTagName('v')[0];
            value = vEl ? vEl.textContent : '';
          }
          rowArr[colIdx] = String(value ?? '').trim();
        }

        for (let k = 0; k < rowArr.length; k++) {
          if (rowArr[k] === undefined) rowArr[k] = '';
        }
        if (rowArr.some((x) => x !== '')) rows.push(rowArr);
      }

      if (rows.length > 0) {
        resultSheets.push({ name: spec.name, rows });
      }
    }

    if (!resultSheets.length) {
      throw new Error('No readable rows found in this Excel workbook.');
    }
    return resultSheets;
  }
};

/* Main Multi-Workspace Engine */
class LabEngine {
  constructor() {
    this.db = new LabDB();
    this.index = new FastLabIndex();
    this.workspaces = new Map();
    this.nodes = new Map();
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
      name: (name || 'My Workspace').trim(),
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
      category: (itemData.category || 'Item').trim(),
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

  /* Bulk ADD items from Excel/CSV (ALWAYS appends, NEVER overwrites existing items) */
  async bulkAddItems(wsId, nodeAddr, itemsArray) {
    const node = this.getNode(wsId, nodeAddr);
    if (!node) throw new Error('Select or create a location first before importing Excel.');

    const records = [];
    const now = Date.now();
    for (const itemData of itemsArray) {
      const name = String(itemData.name || '').trim();
      if (!name) continue;
      const addr = `${nodeAddr}.${node.nextItemSeq++}`;
      const record = {
        key: makeKey(wsId, addr),
        wsId,
        nodeKey: node.key,
        addr,
        nodeAddr,
        name,
        category: String(itemData.category || 'Item').trim(),
        notes: String(itemData.notes || '').trim(),
        fields: (itemData.fields || []).filter((f) => f.k.trim() && f.v.trim()),
        attachments: [],
        updatedAt: now
      };
      records.push(record);
      this.index.upsertItem(record);
    }

    if (records.length) {
      await this.db.put('nodes', node);
      await this.db.bulkPut('items', records);
      this.itemCount += records.length;
    }
    return records.length;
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
      format: 'FindMe-JSON',
      version: 6,
      workspaceName: ws.name,
      exportedAt: new Date().toISOString(),
      nodes: nodes.map(({ key, wsId: _w, ...rest }) => rest),
      items: items.map(({ key, wsId: _w, nodeKey, ...rest }) => rest),
      images: serializedImages,
      attachments: serializedAtts
    });
  }

  /* Imports FindMe-JSON or legacy LabMap-JSON into a NEW workspace (NEVER overwrites) */
  async importJSONAsNewWorkspace(parsed, fallbackName = 'Imported Map', presetUrl = null) {
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('Invalid JSON structure.');
    }
    const data = parsed.format === 'LabMap-Bundle' && Array.isArray(parsed.spaces) && parsed.spaces.length
      ? parsed.spaces[0]
      : parsed;

    if (!Array.isArray(data.nodes) || !Array.isArray(data.items)) {
      throw new Error('Invalid FindMe JSON: missing nodes or items.');
    }

    const rootNode = data.nodes.find((n) => n.addr === '1');
    const wsName = data.workspaceName || data.spaceName || fallbackName || rootNode?.name || 'Imported Map';
    const ws = await this.createWorkspace(wsName, presetUrl);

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
}

window.LabEngine = LabEngine;
window.AddrUtil = AddrUtil;
window.compressImageFile = compressImageFile;
window.SpreadsheetParser = SpreadsheetParser;
