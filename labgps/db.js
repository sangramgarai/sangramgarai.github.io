/**
 * db.js — Hardened ES Module IndexedDB Layer for LabGPS
 * Stores: nodes, images (compressed Blobs), items, templates
 * Includes strict schema validation and image MIME allowlisting.
 */

const DB_NAME = 'LabGPSInventoryDB';
const DB_VERSION = 1;

const ALLOWED_IMAGE_MIMES = new Set([
  'image/webp',
  'image/jpeg',
  'image/png',
  'image/gif'
]);

const ALLOWED_NODE_TYPES = new Set([
  'Building', 'Room', 'Freezer', 'Cabinet', 'Shelf', 'Rack', 'Box', 'Bench', 'Container'
]);

const PATH_CODE_RE = /^\d+(?:\.\d+)*$/;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB safety cap

let dbInstance = null;

export function generateUID(prefix = 'id') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${hex}`;
}

function clampString(val, maxLen = 250, fallback = '') {
  if (typeof val !== 'string') return fallback;
  return val.trim().slice(0, maxLen);
}

function sanitizeCoords(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const x = Number(raw.x);
  const y = Number(raw.y);
  const w = Number(raw.w);
  const h = Number(raw.h);
  if (![x, y, w, h].every(Number.isFinite)) return null;
  if (w <= 0 || h <= 0) return null;
  return {
    x: Math.max(0, Math.min(100, x)),
    y: Math.max(0, Math.min(100, y)),
    w: Math.max(0.5, Math.min(100, w)),
    h: Math.max(0.5, Math.min(100, h))
  };
}

export function sanitizeNode(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const uid = clampString(raw.uid, 120);
  const pathCode = clampString(raw.pathCode, 120);
  if (!uid || !PATH_CODE_RE.test(pathCode)) return null;
  const type = ALLOWED_NODE_TYPES.has(raw.type) ? raw.type : 'Container';

  return {
    uid,
    parentId: typeof raw.parentId === 'string' && raw.parentId.trim() ? clampString(raw.parentId, 120) : null,
    pathCode,
    name: clampString(raw.name, 160, 'Unnamed Location'),
    type,
    coords: sanitizeCoords(raw.coords),
    imageId: typeof raw.imageId === 'string' && raw.imageId.trim() ? clampString(raw.imageId, 120) : null,
    createdAt: Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : Date.now(),
    updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : Date.now()
  };
}

export function sanitizeItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const uid = clampString(raw.uid, 120);
  const nodeId = clampString(raw.nodeId, 120);
  const pathCode = clampString(raw.pathCode, 120);
  if (!uid || !nodeId || !PATH_CODE_RE.test(pathCode)) return null;

  const fields = [];
  if (Array.isArray(raw.fields)) {
    for (const f of raw.fields.slice(0, 100)) {
      if (!f || typeof f !== 'object') continue;
      const key = clampString(f.key, 100);
      const value = clampString(f.value, 500);
      if (key || value) fields.push({ key: key || 'Note', value });
    }
  }

  return {
    uid,
    nodeId,
    pathCode,
    name: clampString(raw.name, 200, 'Unnamed Item'),
    category: clampString(raw.category, 80, 'General'),
    fields,
    createdAt: Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : Date.now(),
    updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : Date.now()
  };
}

export function sanitizeTemplate(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const uid = clampString(raw.uid, 120);
  const name = clampString(raw.name, 80);
  if (!uid || !name) return null;

  const defaultKeys = Array.isArray(raw.defaultKeys)
    ? raw.defaultKeys.slice(0, 60).map((k) => clampString(k, 100)).filter(Boolean)
    : [];

  return { uid, name, defaultKeys };
}

export function isAllowedImageMime(mime) {
  return typeof mime === 'string' && ALLOWED_IMAGE_MIMES.has(mime.toLowerCase());
}

export function open() {
  if (dbInstance) return Promise.resolve(dbInstance);

  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (e) => {
      const db = e.target.result;

      if (!db.objectStoreNames.contains('nodes')) {
        const nodeStore = db.createObjectStore('nodes', { keyPath: 'uid' });
        nodeStore.createIndex('parentId', 'parentId', { unique: false });
        nodeStore.createIndex('pathCode', 'pathCode', { unique: false });
      }

      if (!db.objectStoreNames.contains('images')) {
        db.createObjectStore('images', { keyPath: 'imageId' });
      }

      if (!db.objectStoreNames.contains('items')) {
        const itemStore = db.createObjectStore('items', { keyPath: 'uid' });
        itemStore.createIndex('nodeId', 'nodeId', { unique: false });
        itemStore.createIndex('pathCode', 'pathCode', { unique: false });
      }

      if (!db.objectStoreNames.contains('templates')) {
        db.createObjectStore('templates', { keyPath: 'uid' });
      }
    };

    req.onsuccess = async (e) => {
      dbInstance = e.target.result;
      await ensureDefaultTemplates();
      resolve(dbInstance);
    };

    req.onerror = () => reject(req.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
  });
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function ensureDefaultTemplates() {
  const existing = await getAllTemplates();
  if (existing.length > 0) return;

  const defaults = [
    {
      uid: 'tpl_culture',
      name: 'Culture',
      defaultKeys: ['Strain', 'Passage', 'Media', 'Temp', 'Biosafety', 'Date Frozen', 'Owner']
    },
    {
      uid: 'tpl_chemical',
      name: 'Chemical',
      defaultKeys: ['CAS', 'Formula', 'Concentration', 'Purity', 'Hazard', 'Lot', 'Expiry']
    },
    {
      uid: 'tpl_general',
      name: 'General',
      defaultKeys: ['Catalog #', 'Vendor', 'Quantity', 'Notes']
    }
  ];

  const db = await open();
  const tx = db.transaction('templates', 'readwrite');
  const store = tx.objectStore('templates');
  for (const tpl of defaults) store.put(tpl);
  await txDone(tx);
}

// ---- Nodes ----
export async function getAllNodes() {
  const db = await open();
  const tx = db.transaction('nodes', 'readonly');
  return reqToPromise(tx.objectStore('nodes').getAll());
}

export async function getNode(uid) {
  const db = await open();
  const tx = db.transaction('nodes', 'readonly');
  return reqToPromise(tx.objectStore('nodes').get(uid));
}

export async function putNode(node) {
  const clean = sanitizeNode(node);
  if (!clean) throw new Error('Invalid location node payload');
  const db = await open();
  const tx = db.transaction('nodes', 'readwrite');
  tx.objectStore('nodes').put(clean);
  await txDone(tx);
  return clean;
}

export async function putNodesBulk(nodes) {
  const db = await open();
  const tx = db.transaction('nodes', 'readwrite');
  const store = tx.objectStore('nodes');
  for (const n of nodes) {
    const clean = sanitizeNode(n);
    if (clean) store.put(clean);
  }
  await txDone(tx);
}

// ---- Images (Blob-only, MIME-allowlisted) ----
export async function getImage(imageId) {
  if (!imageId) return null;
  const db = await open();
  const tx = db.transaction('images', 'readonly');
  const rec = await reqToPromise(tx.objectStore('images').get(imageId));
  if (!rec || !(rec.blob instanceof Blob)) return null;
  if (!isAllowedImageMime(rec.blob.type)) return null;
  return rec.blob;
}

export async function putImage(imageId, blob) {
  if (!imageId || !(blob instanceof Blob)) throw new Error('Invalid image blob');
  if (!isAllowedImageMime(blob.type)) {
    throw new Error(`Unsupported image type: ${blob.type || 'unknown'}`);
  }
  if (blob.size > MAX_IMAGE_BYTES) {
    throw new Error('Image exceeds maximum allowed size (15 MB)');
  }
  const db = await open();
  const tx = db.transaction('images', 'readwrite');
  tx.objectStore('images').put({ imageId: clampString(imageId, 120), blob });
  await txDone(tx);
}

export async function deleteImage(imageId) {
  if (!imageId) return;
  const db = await open();
  const tx = db.transaction('images', 'readwrite');
  tx.objectStore('images').delete(imageId);
  await txDone(tx);
}

export async function getAllImageIds() {
  const db = await open();
  const tx = db.transaction('images', 'readonly');
  return reqToPromise(tx.objectStore('images').getAllKeys());
}

// ---- Items ----
export async function getAllItems() {
  const db = await open();
  const tx = db.transaction('items', 'readonly');
  return reqToPromise(tx.objectStore('items').getAll());
}

export async function getItemsByNode(nodeId) {
  const db = await open();
  const tx = db.transaction('items', 'readonly');
  const idx = tx.objectStore('items').index('nodeId');
  return reqToPromise(idx.getAll(nodeId));
}

export async function putItem(item) {
  const clean = sanitizeItem(item);
  if (!clean) throw new Error('Invalid item payload');
  const db = await open();
  const tx = db.transaction('items', 'readwrite');
  tx.objectStore('items').put(clean);
  await txDone(tx);
  return clean;
}

export async function putItemsBulk(items) {
  const db = await open();
  const BATCH = 2000;
  for (let i = 0; i < items.length; i += BATCH) {
    const slice = items.slice(i, i + BATCH);
    const tx = db.transaction('items', 'readwrite');
    const store = tx.objectStore('items');
    for (const it of slice) {
      const clean = sanitizeItem(it);
      if (clean) store.put(clean);
    }
    await txDone(tx);
  }
}

export async function deleteItem(uid) {
  const db = await open();
  const tx = db.transaction('items', 'readwrite');
  tx.objectStore('items').delete(uid);
  await txDone(tx);
}

// ---- Templates ----
export async function getAllTemplates() {
  const db = await open();
  const tx = db.transaction('templates', 'readonly');
  return reqToPromise(tx.objectStore('templates').getAll());
}

export async function putTemplate(tpl) {
  const clean = sanitizeTemplate(tpl);
  if (!clean) throw new Error('Invalid template payload');
  const db = await open();
  const tx = db.transaction('templates', 'readwrite');
  tx.objectStore('templates').put(clean);
  await txDone(tx);
  return clean;
}

// ---- Hierarchical PathCode Helpers ----
export function computeNextChildPathCode(parentPathCode, siblingNodes) {
  let maxNum = 0;
  for (const s of siblingNodes) {
    const parts = String(s.pathCode || '').split('.');
    const last = parseInt(parts[parts.length - 1], 10);
    if (!Number.isNaN(last) && last > maxNum) maxNum = last;
  }
  const nextNum = maxNum + 1;
  return parentPathCode ? `${parentPathCode}.${nextNum}` : `${nextNum}`;
}

export async function moveNodeSubtree(nodeUid, newParentUid) {
  const allNodes = await getAllNodes();
  const nodeMap = new Map(allNodes.map((n) => [n.uid, n]));
  const target = nodeMap.get(nodeUid);
  if (!target) throw new Error('Node not found');

  let cursor = newParentUid ? nodeMap.get(newParentUid) : null;
  while (cursor) {
    if (cursor.uid === nodeUid) {
      throw new Error('Cannot move a location inside its own descendant.');
    }
    cursor = cursor.parentId ? nodeMap.get(cursor.parentId) : null;
  }

  const newParent = newParentUid ? nodeMap.get(newParentUid) : null;
  const newSiblings = allNodes.filter(
    (n) => (n.parentId || null) === (newParentUid || null) && n.uid !== nodeUid
  );

  const oldPrefix = target.pathCode;
  const newPrefix = computeNextChildPathCode(newParent ? newParent.pathCode : null, newSiblings);

  const childrenByParent = new Map();
  for (const n of allNodes) {
    const p = n.parentId || null;
    if (!childrenByParent.has(p)) childrenByParent.set(p, []);
    childrenByParent.get(p).push(n);
  }

  const updatedNodes = [];
  const affectedNodeIds = new Set();

  function walk(node, isRootMove) {
    if (isRootMove) {
      node.parentId = newParentUid || null;
      if (!newParentUid) node.coords = null;
      node.pathCode = newPrefix;
    } else {
      const suffix = node.pathCode.slice(oldPrefix.length);
      node.pathCode = newPrefix + suffix;
    }
    node.updatedAt = Date.now();
    updatedNodes.push(node);
    affectedNodeIds.add(node.uid);

    const kids = childrenByParent.get(node.uid) || [];
    for (const k of kids) walk(k, false);
  }

  walk(target, true);

  const updatedItems = [];
  const nodePathLookup = new Map(updatedNodes.map((n) => [n.uid, n.pathCode]));
  for (const nUid of affectedNodeIds) {
    const items = await getItemsByNode(nUid);
    const nextPath = nodePathLookup.get(nUid);
    for (const it of items) {
      it.pathCode = nextPath;
      it.updatedAt = Date.now();
      updatedItems.push(it);
    }
  }

  await putNodesBulk(updatedNodes);
  if (updatedItems.length > 0) await putItemsBulk(updatedItems);

  return { updatedNodes, updatedItems };
}

export async function deleteNodeSubtree(nodeUid) {
  const allNodes = await getAllNodes();
  const childrenByParent = new Map();
  for (const n of allNodes) {
    const p = n.parentId || null;
    if (!childrenByParent.has(p)) childrenByParent.set(p, []);
    childrenByParent.get(p).push(n);
  }

  const nodeMap = new Map(allNodes.map((n) => [n.uid, n]));
  const toDeleteNodes = [];
  const toDeleteImages = [];

  function collect(uid) {
    const n = nodeMap.get(uid);
    if (!n) return;
    toDeleteNodes.push(n.uid);
    if (n.imageId) toDeleteImages.push(n.imageId);
    const kids = childrenByParent.get(uid) || [];
    for (const k of kids) collect(k.uid);
  }
  collect(nodeUid);

  const toDeleteItems = [];
  for (const nUid of toDeleteNodes) {
    const items = await getItemsByNode(nUid);
    for (const it of items) toDeleteItems.push(it.uid);
  }

  const db = await open();
  const tx = db.transaction(['nodes', 'images', 'items'], 'readwrite');
  const nStore = tx.objectStore('nodes');
  const imgStore = tx.objectStore('images');
  const iStore = tx.objectStore('items');

  for (const uid of toDeleteNodes) nStore.delete(uid);
  for (const imgId of toDeleteImages) imgStore.delete(imgId);
  for (const iUid of toDeleteItems) iStore.delete(iUid);

  await txDone(tx);
  return { deletedNodeUids: toDeleteNodes, deletedItemUids: toDeleteItems };
}

export async function clearAll() {
  const db = await open();
  const tx = db.transaction(['nodes', 'images', 'items', 'templates'], 'readwrite');
  tx.objectStore('nodes').clear();
  tx.objectStore('images').clear();
  tx.objectStore('items').clear();
  tx.objectStore('templates').clear();
  await txDone(tx);
  await ensureDefaultTemplates();
}

export async function compressImageFile(file, maxDim = 1920, quality = 0.82) {
  if (!(file instanceof Blob) || !isAllowedImageMime(file.type)) {
    throw new Error('Only PNG, JPEG, WebP, and GIF images are allowed.');
  }

  const bitmap = await createImageBitmap(file);
  let { width, height } = bitmap;
  if (width > maxDim || height > maxDim) {
    const ratio = Math.min(maxDim / width, maxDim / height);
    width = Math.round(width * ratio);
    height = Math.round(height * ratio);
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob && isAllowedImageMime(blob.type)) return resolve(blob);
        canvas.toBlob(
          (jpegBlob) => (jpegBlob ? resolve(jpegBlob) : reject(new Error('Image compression failed'))),
          'image/jpeg',
          quality
        );
      },
      'image/webp',
      quality
    );
  });
}

export async function seedBulkTestData(count = 10000, onProgress = () => {}) {
  const t0 = performance.now();
  let existingNodes = await getAllNodes();
  let leafNodes = [];

  if (existingNodes.length < 10) {
    const newNodes = [];
    const bUid = generateUID('node');
    newNodes.push({
      uid: bUid, parentId: null, pathCode: '1', name: 'Biosciences Building A',
      type: 'Building', coords: null, imageId: null, createdAt: Date.now(), updatedAt: Date.now()
    });

    const rooms = ['Molecular Lab 101', 'Cell Culture Suite 102', 'Chemical Store 103'];
    rooms.forEach((rName, rIdx) => {
      const rUid = generateUID('node');
      const rPath = `1.${rIdx + 1}`;
      newNodes.push({
        uid: rUid, parentId: bUid, pathCode: rPath, name: rName, type: 'Room',
        coords: { x: 8 + rIdx * 30, y: 20, w: 24, h: 45 }, imageId: null,
        createdAt: Date.now(), updatedAt: Date.now()
      });

      for (let f = 1; f <= 3; f++) {
        const fUid = generateUID('node');
        const fPath = `${rPath}.${f}`;
        const fType = rIdx === 2 ? 'Cabinet' : 'Freezer';
        newNodes.push({
          uid: fUid, parentId: rUid, pathCode: fPath,
          name: `${fType === 'Cabinet' ? 'Flammables Cabinet' : '-80°C Freezer'} #${f}`,
          type: fType, coords: { x: 6 + (f - 1) * 30, y: 15, w: 25, h: 60 },
          imageId: null, createdAt: Date.now(), updatedAt: Date.now()
        });

        for (let b = 1; b <= 4; b++) {
          const boxUid = generateUID('node');
          const boxPath = `${fPath}.${b}`;
          const boxNode = {
            uid: boxUid, parentId: fUid, pathCode: boxPath,
            name: `Rack ${f} - Box ${b}`, type: 'Box',
            coords: { x: 5 + ((b - 1) % 2) * 46, y: 10 + Math.floor((b - 1) / 2) * 44, w: 42, h: 38 },
            imageId: null, createdAt: Date.now(), updatedAt: Date.now()
          };
          newNodes.push(boxNode);
          leafNodes.push(boxNode);
        }
      }
    });

    await putNodesBulk(newNodes);
    existingNodes = newNodes;
  } else {
    leafNodes = existingNodes;
  }

  const strains = ['E. coli DH5α', 'E. coli BL21(DE3)', 'HEK293T', 'HeLa S3', 'CHO-K1', 'S. cerevisiae BY4741', 'Jurkat E6-1', 'Vero E6'];
  const chemicals = [
    ['Sodium Chloride', '7647-14-5', 'NaCl', 'Low'],
    ['Tris-HCl', '1185-53-1', 'C4H11NO3·HCl', 'Irritant'],
    ['DMSO', '67-68-5', 'C2H6OS', 'Combustible'],
    ['Ethanol 200 Proof', '64-17-5', 'C2H5OH', 'Flammable'],
    ['IPTG', '367-93-1', 'C9H18O5S', 'Low'],
    ['Ampicillin Sodium', '69-52-3', 'C16H18N3NaO4S', 'Sensitizer'],
    ['Formaldehyde 37%', '50-00-0', 'CH2O', 'Toxic'],
    ['Acetonitrile HPLC', '75-05-8', 'CH3CN', 'Flammable/Toxic']
  ];
  const owners = ['Dr. Rao', 'A. Sharma', 'M. Chen', 'S. Patel', 'K. Verma', 'J. Lee'];

  const items = new Array(count);
  const now = Date.now();

  for (let i = 0; i < count; i++) {
    const node = leafNodes[i % leafNodes.length];
    const isCulture = i % 2 === 0;
    const uid = generateUID('item');

    if (isCulture) {
      const strain = strains[i % strains.length];
      items[i] = {
        uid,
        nodeId: node.uid,
        pathCode: node.pathCode,
        name: `${strain} Clone #${1000 + i}`,
        category: 'Culture',
        fields: [
          { key: 'Strain', value: strain },
          { key: 'Passage', value: String((i % 15) + 1) },
          { key: 'Temp', value: i % 3 === 0 ? '-196°C LN2' : '-80°C' },
          { key: 'Media', value: i % 2 === 0 ? 'LB + 20% Glycerol' : 'DMEM + 10% DMSO' },
          { key: 'Owner', value: owners[i % owners.length] }
        ],
        createdAt: now,
        updatedAt: now
      };
    } else {
      const [chemName, cas, formula, hazard] = chemicals[i % chemicals.length];
      items[i] = {
        uid,
        nodeId: node.uid,
        pathCode: node.pathCode,
        name: `${chemName} Bottle #${1000 + i}`,
        category: 'Chemical',
        fields: [
          { key: 'CAS', value: cas },
          { key: 'Formula', value: formula },
          { key: 'Purity', value: i % 3 === 0 ? '99.9% ACS' : '99.5% MolBio' },
          { key: 'Hazard', value: hazard },
          { key: 'Lot', value: `LOT-${2024 + (i % 3)}-${String(i % 999).padStart(3, '0')}` }
        ],
        createdAt: now,
        updatedAt: now
      };
    }
  }

  onProgress(`Writing ${count.toLocaleString()} items to IndexedDB...`);
  await putItemsBulk(items);
  const ms = Math.round(performance.now() - t0);
  return { count, ms };
}
