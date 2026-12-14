/**
 * search-worker.js — Dedicated Module Web Worker for <20ms Multi-Term & Key:Value Search
 * Maintains an in-memory tokenized inverted index over all nodes and items.
 */

const docs = new Map();
const docTokens = new Map();
const docKVTokens = new Map();
const invertedIndex = new Map();
const kvIndex = new Map();

function tokenize(text) {
  if (!text) return [];
  const lower = String(text).toLowerCase();
  const raw = lower.split(/[^a-z0-9.]+/).filter(Boolean);
  const out = new Set();
  for (const part of raw) {
    out.add(part);
    if (part.includes('.')) {
      for (const seg of part.split('.')) {
        if (seg) out.add(seg);
      }
    }
  }
  return Array.from(out);
}

function removeDoc(uid) {
  const prevTokens = docTokens.get(uid);
  if (prevTokens) {
    for (const tok of prevTokens) {
      const set = invertedIndex.get(tok);
      if (set) {
        set.delete(uid);
        if (set.size === 0) invertedIndex.delete(tok);
      }
    }
    docTokens.delete(uid);
  }

  const prevKV = docKVTokens.get(uid);
  if (prevKV) {
    for (const [k, tok] of prevKV) {
      const valMap = kvIndex.get(k);
      if (valMap) {
        const set = valMap.get(tok);
        if (set) {
          set.delete(uid);
          if (set.size === 0) valMap.delete(tok);
        }
        if (valMap.size === 0) kvIndex.delete(k);
      }
    }
    docKVTokens.delete(uid);
  }

  docs.delete(uid);
}

function indexDoc(summary, generalText, fields) {
  removeDoc(summary.uid);
  docs.set(summary.uid, summary);

  const tokens = new Set(tokenize(generalText));
  if (summary.pathCode) {
    tokens.add(summary.pathCode.toLowerCase());
  }

  const kvPairs = [];
  if (Array.isArray(fields)) {
    for (const f of fields) {
      const kLower = String(f?.key || '').trim().toLowerCase();
      const vStr = String(f?.value || '');
      for (const kt of tokenize(kLower)) tokens.add(kt);
      const valTokens = tokenize(vStr);
      for (const vt of valTokens) {
        tokens.add(vt);
        if (kLower) {
          kvPairs.push([kLower, vt]);
          let valMap = kvIndex.get(kLower);
          if (!valMap) {
            valMap = new Map();
            kvIndex.set(kLower, valMap);
          }
          let set = valMap.get(vt);
          if (!set) {
            set = new Set();
            valMap.set(vt, set);
          }
          set.add(summary.uid);
        }
      }
    }
  }

  for (const tok of tokens) {
    let set = invertedIndex.get(tok);
    if (!set) {
      set = new Set();
      invertedIndex.set(tok, set);
    }
    set.add(summary.uid);
  }

  docTokens.set(summary.uid, tokens);
  if (kvPairs.length) docKVTokens.set(summary.uid, kvPairs);
}

function upsertNode(node) {
  if (!node || typeof node.uid !== 'string') return;
  const summary = {
    uid: node.uid,
    docType: 'node',
    nodeId: node.uid,
    pathCode: String(node.pathCode || ''),
    name: String(node.name || 'Unnamed Location'),
    category: String(node.type || 'Location'),
    preview: `Location • ${node.type || 'Node'}`
  };
  const generalText = `${summary.name} ${summary.category} ${summary.pathCode}`;
  indexDoc(summary, generalText, null);
}

function upsertItem(item) {
  if (!item || typeof item.uid !== 'string') return;
  const preview = (Array.isArray(item.fields) ? item.fields : [])
    .slice(0, 3)
    .map((f) => `${f.key}: ${f.value}`)
    .join(' • ');

  const summary = {
    uid: item.uid,
    docType: 'item',
    nodeId: String(item.nodeId || ''),
    pathCode: String(item.pathCode || ''),
    name: String(item.name || 'Unnamed Item'),
    category: String(item.category || 'General'),
    preview: preview || String(item.category || 'Item')
  };
  const generalText = `${summary.name} ${summary.category} ${summary.pathCode}`;
  indexDoc(summary, generalText, item.fields);
}

function matchGeneralTerm(term) {
  const exact = invertedIndex.get(term);
  const result = new Set(exact || []);

  if (term.length >= 2) {
    for (const [tok, uidSet] of invertedIndex.entries()) {
      if (tok !== term && tok.startsWith(term)) {
        for (const uid of uidSet) result.add(uid);
      }
    }
  }
  return result;
}

function matchKeyValueTerm(keyQuery, valQuery) {
  const result = new Set();
  for (const [kLower, valMap] of kvIndex.entries()) {
    if (kLower === keyQuery || kLower.includes(keyQuery)) {
      for (const [vTok, uidSet] of valMap.entries()) {
        if (!valQuery || vTok === valQuery || vTok.startsWith(valQuery)) {
          for (const uid of uidSet) result.add(uid);
        }
      }
    }
  }
  return result;
}

function intersectSets(sets) {
  if (sets.length === 0) return new Set();
  sets.sort((a, b) => a.size - b.size);
  const [smallest, ...rest] = sets;
  const out = new Set();
  for (const uid of smallest) {
    let ok = true;
    for (const s of rest) {
      if (!s.has(uid)) {
        ok = false;
        break;
      }
    }
    if (ok) out.add(uid);
  }
  return out;
}

function runSearch(rawQuery, limit = 500) {
  const t0 = performance.now();
  const q = String(rawQuery || '').trim().toLowerCase().slice(0, 200);
  if (!q) return { results: [], total: 0, ms: 0 };

  const parts = q.split(/\s+/).filter(Boolean).slice(0, 12);
  const termSets = [];

  for (const part of parts) {
    if (part.includes(':')) {
      const [kPart, ...vRest] = part.split(':');
      const vPart = vRest.join(':');
      if (kPart) {
        termSets.push(matchKeyValueTerm(kPart, vPart));
        continue;
      }
    }
    termSets.push(matchGeneralTerm(part));
  }

  const matchedUids = intersectSets(termSets);
  const scored = [];

  for (const uid of matchedUids) {
    const doc = docs.get(uid);
    if (!doc) continue;
    let score = 0;
    const nameLower = doc.name.toLowerCase();
    const pathLower = doc.pathCode.toLowerCase();

    if (pathLower === q) score += 100;
    else if (pathLower.startsWith(q)) score += 60;

    if (nameLower === q) score += 80;
    else if (nameLower.startsWith(q)) score += 40;
    else if (nameLower.includes(q)) score += 20;

    if (doc.docType === 'node') score += 5;

    scored.push({ doc, score });
  }

  scored.sort((a, b) => b.score - a.score || a.doc.pathCode.localeCompare(b.doc.pathCode));

  const safeLimit = Math.max(1, Math.min(2000, Number(limit) || 500));
  const total = scored.length;
  const results = scored.slice(0, safeLimit).map((s) => s.doc);
  const ms = Number((performance.now() - t0).toFixed(2));
  return { results, total, ms };
}

self.addEventListener('message', (e) => {
  const msg = e.data;
  if (!msg || typeof msg.type !== 'string') return;

  switch (msg.type) {
    case 'INIT_INDEX': {
      const t0 = performance.now();
      docs.clear();
      docTokens.clear();
      docKVTokens.clear();
      invertedIndex.clear();
      kvIndex.clear();

      for (const n of msg.nodes || []) upsertNode(n);
      for (const it of msg.items || []) upsertItem(it);

      self.postMessage({
        type: 'INDEX_READY',
        count: docs.size,
        ms: Math.round(performance.now() - t0)
      });
      break;
    }

    case 'UPSERT_NODE':
      upsertNode(msg.node);
      break;

    case 'UPSERT_NODES_BULK':
      for (const n of msg.nodes || []) upsertNode(n);
      break;

    case 'DELETE_NODES':
      for (const uid of msg.uids || []) removeDoc(uid);
      break;

    case 'UPSERT_ITEM':
      upsertItem(msg.item);
      break;

    case 'UPSERT_ITEMS_BULK':
      for (const it of msg.items || []) upsertItem(it);
      break;

    case 'DELETE_ITEMS':
      for (const uid of msg.uids || []) removeDoc(uid);
      break;

    case 'SEARCH': {
      const res = runSearch(msg.query, msg.limit || 1000);
      self.postMessage({
        type: 'SEARCH_RESULTS',
        requestId: msg.requestId,
        ...res
      });
      break;
    }
  }
});
