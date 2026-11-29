import { CanvasEngine } from './canvas-engine.js';
import {
  downloadSpreadsheet,
  parseSpreadsheetFile,
  exportBatchPDF,
  exportBatchZip,
  verifyCertificateToken,
} from './data-export.js';

const PRESETS = {
  certificate: [
    { id: 'a4-land', label: 'A4 Landscape (297 × 210 mm)', widthMm: 297, heightMm: 210 },
    { id: 'a4-port', label: 'A4 Portrait (210 × 297 mm)', widthMm: 210, heightMm: 297 },
  ],
  badge: [
    { id: 'cr80-v', label: 'CR80 Vertical (54 × 85.6 mm)', widthMm: 54, heightMm: 85.6 },
    { id: 'cr80-h', label: 'CR80 Horizontal (85.6 × 54 mm)', widthMm: 85.6, heightMm: 54 },
    { id: 'lanyard', label: 'Lanyard Badge (90 × 125 mm)', widthMm: 90, heightMm: 125 },
  ],
};

const FREE_ROW_LIMIT = 10;
const PASS_STORAGE_KEY = 'certibadge_event_pass_v1';

const state = {
  columns: [],
  rows: [],
  activeRowIndex: null,
  photoStore: new Map(),
  capacities: {},
  overflowMap: new Map(),
  overflowCursor: -1,
  pendingUpload: null,
  pendingExportKind: null,
  exportLimitOverride: null,
  exportCancelled: false,
  isProUnlocked: false,
};

let engine = null;

/* ============================================================================
 * Monetization Gate: Event Pass Verification
 * ============================================================================ */
async function verifyEventPass(key) {
  const cleanKey = String(key || '').trim().toUpperCase();
  if (!cleanKey) return { valid: false, message: 'Please enter a pass key.' };

  if (cleanKey === 'EVENT-PRO-TEST') {
    localStorage.setItem(PASS_STORAGE_KEY, JSON.stringify({ key: cleanKey, unlockedAt: Date.now() }));
    state.isProUnlocked = true;
    updatePassBadgeUI();
    return { valid: true, message: 'Event Pass activated! Unlimited exports unlocked.' };
  }

  /*
   * PRODUCTION HOOK — Cloudflare Worker + Razorpay Payment Verification
   * Replace with your live endpoint when deploying.
   */

  return { valid: false, message: 'Invalid key. Use EVENT-PRO-TEST for local testing.' };
}

function hydrateEventPass() {
  try {
    const saved = JSON.parse(localStorage.getItem(PASS_STORAGE_KEY) || 'null');
    if (saved && saved.key) state.isProUnlocked = true;
  } catch {
    state.isProUnlocked = false;
  }
  updatePassBadgeUI();
}

function updatePassBadgeUI() {
  const el = document.getElementById('passStatusLabel');
  if (!el) return;
  el.textContent = state.isProUnlocked ? 'Event Pass Active' : 'Free (10 rows)';
}

function showToast(msg, type = 'info') {
  const container = document.getElementById('toastContainer');
  const t = document.createElement('div');
  t.className = `toast ${type}`;
  t.textContent = msg;
  container.appendChild(t);
  setTimeout(() => t.remove(), 3400);
}

function openModal(id) {
  document.getElementById(id)?.classList.remove('hidden');
}

function closeModal(id) {
  document.getElementById(id)?.classList.add('hidden');
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/* ============================================================================
 * Sync Canvas Placeholders <-> Data Table Columns
 * ============================================================================ */
function syncColumnsFromCanvas() {
  const dynamicObjs = engine.getDynamicObjects();
  const fieldNames = [];
  let hasPhoto = false;

  for (const obj of dynamicObjs) {
    if (obj.customType === 'dynamic-qr') continue;
    if (obj.fieldName && !fieldNames.includes(obj.fieldName)) {
      fieldNames.push(obj.fieldName);
    }
    if (obj.customType === 'dynamic-photo') {
      hasPhoto = true;
    }
  }

  state.columns = fieldNames;

  for (const row of state.rows) {
    for (const col of state.columns) {
      if (!(col in row)) row[col] = '';
    }
  }

  document.getElementById('photoBatchWrapper').classList.toggle('hidden', !hasPhoto);

  const fnSelect = document.getElementById('exportFilenameCol');
  const prevVal = fnSelect.value;
  fnSelect.innerHTML = '';
  const textCols = dynamicObjs
    .filter((o) => o.customType === 'dynamic-text')
    .map((o) => o.fieldName);

  if (textCols.length) {
    textCols.forEach((col) => {
      const opt = document.createElement('option');
      opt.value = col;
      opt.textContent = `{{${col}}}.png`;
      fnSelect.appendChild(opt);
    });
    if (textCols.includes(prevVal)) fnSelect.value = prevVal;
  } else {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'Record_1.png';
    fnSelect.appendChild(opt);
  }

  recalculateOverflowsAndRenderTable();
}

function recalculateOverflowsAndRenderTable() {
  state.capacities = engine.getAllCapacities();
  state.overflowMap.clear();

  const textObjs = engine
    .getDynamicObjects()
    .filter((o) => o.customType === 'dynamic-text');

  state.rows.forEach((row, rowIdx) => {
    for (const obj of textObjs) {
      const result = engine.checkValueOverflow(obj, row[obj.fieldName]);
      if (result?.overflow) {
        state.overflowMap.set(`${rowIdx}::${obj.fieldName}`, result);
      }
    }
  });

  updateOverflowBadge();
  renderTable();
  refreshCanvasPreview();
  updateSelectedPropertiesPanel(engine.canvas.getActiveObject());
}

function updateOverflowBadge() {
  const count = state.overflowMap.size;
  const badge = document.getElementById('btnOverflowBadge');
  const text = document.getElementById('overflowCountText');
  if (count > 0) {
    badge.classList.remove('hidden');
    text.textContent = `${count} Overflow Warning${count === 1 ? '' : 's'}`;
  } else {
    badge.classList.add('hidden');
    state.overflowCursor = -1;
  }
}

function jumpToNextOverflow() {
  const keys = Array.from(state.overflowMap.keys());
  if (!keys.length) return;
  state.overflowCursor = (state.overflowCursor + 1) % keys.length;
  const [rowStr, colName] = keys[state.overflowCursor].split('::');
  const rowIdx = Number(rowStr);

  document.getElementById('dataDock').classList.remove('collapsed');
  setActivePreviewRow(rowIdx);

  const input = document.querySelector(
    `input.cell-input[data-row="${rowIdx}"][data-col="${CSS.escape(colName)}"]`
  );
  if (input) {
    input.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
    input.focus();
  }
}

/* ============================================================================
 * Interactive Spreadsheet Table Rendering & Excel/Sheets Paste
 * ============================================================================ */
function renderTable() {
  const emptyState = document.getElementById('emptyTableState');
  const tableScroll = document.getElementById('tableScroll');
  const thead = document.getElementById('tableHead');
  const tbody = document.getElementById('tableBody');
  document.getElementById('rowCountBadge').textContent = `${state.rows.length} row${state.rows.length === 1 ? '' : 's'}`;

  if (!state.columns.length) {
    emptyState.classList.remove('hidden');
    tableScroll.classList.add('hidden');
    return;
  }

  emptyState.classList.add('hidden');
  tableScroll.classList.remove('hidden');

  const trHead = document.createElement('tr');
  const thNum = document.createElement('th');
  thNum.textContent = '#';
  trHead.appendChild(thNum);

  for (const col of state.columns) {
    const th = document.createElement('th');
    th.textContent = col;
    const cap = state.capacities[col];
    if (cap) {
      const span = document.createElement('span');
      span.className = cap.autoShrink ? 'col-cap-tag auto-shrink-tag' : 'col-cap-tag';
      span.textContent = cap.autoShrink ? '[Auto-Shrink]' : `[~${cap.maxChars} chars]`;
      th.appendChild(span);
    } else if (col === 'Photo') {
      const span = document.createElement('span');
      span.className = 'col-cap-tag';
      span.textContent = '[Filename]';
      th.appendChild(span);
    }
    trHead.appendChild(th);
  }

  const thDel = document.createElement('th');
  thDel.textContent = '';
  trHead.appendChild(thDel);
  thead.innerHTML = '';
  thead.appendChild(trHead);

  tbody.innerHTML = '';
  state.rows.forEach((row, rowIdx) => {
    const tr = document.createElement('tr');
    if (state.activeRowIndex === rowIdx) tr.classList.add('active-row');

    const tdNum = document.createElement('td');
    tdNum.className = 'row-num-cell';
    tdNum.textContent = String(rowIdx + 1);
    tdNum.title = 'Click to preview this row on canvas';
    tdNum.addEventListener('click', () => setActivePreviewRow(rowIdx));
    tr.appendChild(tdNum);

    state.columns.forEach((col, colIdx) => {
      const td = document.createElement('td');
      const overflowInfo = state.overflowMap.get(`${rowIdx}::${col}`);
      if (overflowInfo) {
        td.classList.add('cell-overflow');
        td.title = overflowInfo.reason;
      }

      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'cell-input';
      input.value = row[col] ?? '';
      input.dataset.row = String(rowIdx);
      input.dataset.col = col;
      input.dataset.colIdx = String(colIdx);
      input.placeholder = col === 'Photo' ? 'photo.jpg' : '';

      input.addEventListener('focus', () => {
        if (state.activeRowIndex !== rowIdx) {
          setActivePreviewRow(rowIdx, false);
        }
      });

      input.addEventListener('input', (e) => {
        state.rows[rowIdx][col] = e.target.value;
        validateSingleCellAndRefresh(rowIdx, col, td);
      });

      input.addEventListener('keydown', (e) => handleTableKeydown(e, rowIdx, colIdx));
      input.addEventListener('paste', (e) => handleTablePaste(e, rowIdx, colIdx));

      td.appendChild(input);

      if (col === 'Photo' && row[col]) {
        const key = String(row[col]).trim().toLowerCase();
        const stem = key.replace(/\.[^.]+$/, '');
        const matched = state.photoStore.has(key) || state.photoStore.has(stem);
        const dot = document.createElement('span');
        dot.className = `photo-status-dot ${matched ? 'matched' : ''}`;
        dot.title = matched ? 'Photo matched' : 'Photo file not uploaded yet';
        td.style.position = 'relative';
        dot.style.position = 'absolute';
        dot.style.right = '6px';
        dot.style.top = '50%';
        dot.style.transform = 'translateY(-50%)';
        td.appendChild(dot);
      }

      tr.appendChild(td);
    });

    const tdAct = document.createElement('td');
    tdAct.className = 'row-action-cell';
    const delBtn = document.createElement('button');
    delBtn.className = 'btn btn-ghost btn-xs danger-text';
    delBtn.textContent = '×';
    delBtn.title = 'Delete row';
    delBtn.addEventListener('click', () => deleteRow(rowIdx));
    tdAct.appendChild(delBtn);
    tr.appendChild(tdAct);

    tbody.appendChild(tr);
  });
}

function validateSingleCellAndRefresh(rowIdx, col, tdEl) {
  const textObj = engine
    .getDynamicObjects()
    .find((o) => o.customType === 'dynamic-text' && o.fieldName === col);

  const key = `${rowIdx}::${col}`;
  if (textObj) {
    const res = engine.checkValueOverflow(textObj, state.rows[rowIdx][col]);
    if (res?.overflow) {
      state.overflowMap.set(key, res);
      tdEl.classList.add('cell-overflow');
      tdEl.title = res.reason;
    } else {
      state.overflowMap.delete(key);
      tdEl.classList.remove('cell-overflow');
      tdEl.title = '';
    }
  }
  updateOverflowBadge();
  refreshCanvasPreview();
}

function handleTableKeydown(e, rowIdx, colIdx) {
  if (e.key === 'Enter') {
    e.preventDefault();
    if (rowIdx === state.rows.length - 1) {
      addEmptyRow();
    }
    const nextInput = document.querySelector(
      `input.cell-input[data-row="${rowIdx + 1}"][data-col-idx="${colIdx}"]`
    );
    nextInput?.focus();
  }
}

function handleTablePaste(e, startRow, startColIdx) {
  const rawText = e.clipboardData?.getData('text/plain');
  if (!rawText) return;

  if (!rawText.includes('\t') && !rawText.includes('\n')) return;
  e.preventDefault();

  const lines = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  const matrix = lines.map((line) => line.split('\t'));
  const maxColsNeeded = Math.max(...matrix.map((r) => r.length));

  while (startColIdx + maxColsNeeded > state.columns.length) {
    const newColName = `Field_${state.columns.length + 1}`;
    engine.addDynamicText(newColName);
    if (!state.columns.includes(newColName)) {
      state.columns.push(newColName);
    }
  }

  while (startRow + matrix.length > state.rows.length) {
    const blank = {};
    state.columns.forEach((c) => (blank[c] = ''));
    state.rows.push(blank);
  }

  for (let r = 0; r < matrix.length; r++) {
    for (let c = 0; c < matrix[r].length; c++) {
      const colName = state.columns[startColIdx + c];
      if (colName) {
        state.rows[startRow + r][colName] = matrix[r][c].trim();
      }
    }
  }

  recalculateOverflowsAndRenderTable();
  setActivePreviewRow(startRow);
  showToast(`Pasted ${matrix.length} row(s) from clipboard.`, 'success');
}

function addEmptyRow() {
  if (!state.columns.length) {
    showToast('Add at least one {{Field}} placeholder first.', 'error');
    return;
  }
  const blank = {};
  state.columns.forEach((c) => (blank[c] = ''));
  state.rows.push(blank);
  recalculateOverflowsAndRenderTable();
  setActivePreviewRow(state.rows.length - 1);
}

function deleteRow(index) {
  state.rows.splice(index, 1);
  if (state.activeRowIndex !== null) {
    if (state.rows.length === 0) state.activeRowIndex = null;
    else if (state.activeRowIndex >= state.rows.length) {
      state.activeRowIndex = state.rows.length - 1;
    }
  }
  recalculateOverflowsAndRenderTable();
}

function setActivePreviewRow(rowIdx, reRenderTable = true) {
  if (rowIdx === null || rowIdx < 0 || rowIdx >= state.rows.length) {
    state.activeRowIndex = null;
  } else {
    state.activeRowIndex = rowIdx;
  }

  const indicator = document.getElementById('previewRowIndicator');
  if (state.activeRowIndex === null) {
    indicator.textContent = 'Design Mode (Placeholders)';
  } else {
    indicator.textContent = `Previewing Row ${state.activeRowIndex + 1} of ${state.rows.length}`;
  }

  if (reRenderTable) {
    document.querySelectorAll('#tableBody tr').forEach((tr, i) => {
      tr.classList.toggle('active-row', i === state.activeRowIndex);
    });
  }
  refreshCanvasPreview();
}

function refreshCanvasPreview() {
  if (state.activeRowIndex === null || !state.rows[state.activeRowIndex]) {
    engine.applyRowPreview(null, state.photoStore, new Set(), 0);
    return;
  }
  const rowOverflowFields = new Set();
  for (const col of state.columns) {
    if (state.overflowMap.has(`${state.activeRowIndex}::${col}`)) {
      rowOverflowFields.add(col);
    }
  }
  engine.applyRowPreview(
    state.rows[state.activeRowIndex],
    state.photoStore,
    rowOverflowFields,
    state.activeRowIndex
  );
}

function jumpToLongestRow() {
  if (!state.rows.length) {
    showToast('No rows in the table yet.', 'error');
    return;
  }
  const textCols = engine
    .getDynamicObjects()
    .filter((o) => o.customType === 'dynamic-text')
    .map((o) => o.fieldName);

  let bestIdx = 0;
  let bestLen = -1;
  state.rows.forEach((row, i) => {
    for (const col of textCols) {
      const len = String(row[col] ?? '').length;
      if (len > bestLen) {
        bestLen = len;
        bestIdx = i;
      }
    }
  });
  setActivePreviewRow(bestIdx);
  showToast(`Jumped to Row ${bestIdx + 1} (longest value: ${bestLen} chars).`);
}

/* ============================================================================
 * Right Properties Panel Synchronization
 * ============================================================================ */
function updateSelectedPropertiesPanel(obj) {
  const empty = document.getElementById('noSelectionState');
  const form = document.getElementById('propsForm');
  const badge = document.getElementById('selectedObjBadge');

  const dynGroup = document.getElementById('dynamicFieldProps');
  const photoGroup = document.getElementById('photoProps');
  const qrGroup = document.getElementById('qrProps');
  const textGroup = document.getElementById('textProps');
  const shapeGroup = document.getElementById('shapeProps');

  if (!obj || obj.isBackground) {
    empty.classList.remove('hidden');
    form.classList.add('hidden');
    badge.textContent = obj?.isBackground ? 'Background' : 'None';
    return;
  }

  empty.classList.add('hidden');
  form.classList.remove('hidden');

  const isDynText = obj.customType === 'dynamic-text';
  const isDynPhoto = obj.customType === 'dynamic-photo';
  const isDynQr = obj.customType === 'dynamic-qr';
  const isText = isDynText || obj.customType === 'static-text' || obj.type === 'textbox';
  const isShape = obj.customType === 'shape';

  badge.textContent = isDynText
    ? `{{${obj.fieldName}}}`
    : isDynPhoto
    ? '{{Photo}}'
    : isDynQr
    ? '{{QR + Serial}}'
    : isText
    ? 'Static Text'
    : isShape
    ? 'Shape'
    : 'Element';

  dynGroup.classList.toggle('hidden', !isDynText);
  photoGroup.classList.toggle('hidden', !isDynPhoto);
  qrGroup.classList.toggle('hidden', !isDynQr);
  textGroup.classList.toggle('hidden', !isText);
  shapeGroup.classList.toggle('hidden', !isShape);

  if (isDynText) {
    document.getElementById('propFieldName').value = obj.fieldName;
    document.getElementById('propAutoShrink').checked = Boolean(obj.autoShrink);
    document.getElementById('propMultiline').checked = Boolean(obj.multiline);
    document.getElementById('maxLinesRow').classList.toggle('hidden', !obj.multiline);
    document.getElementById('propMaxLines').value = obj.maxLines || 2;

    const cap = engine.getFieldCapacity(obj);
    const capBox = document.getElementById('capacityIndicator');
    const capText = document.getElementById('capacityText');
    if (cap) {
      capText.textContent = cap.autoShrink
        ? `${obj.fieldName} (Auto-Shrink ON, box ${cap.boxWidth}px)`
        : `${obj.fieldName} (≈ ${cap.maxChars} chars max)`;
      const hasAnyOverflow = Array.from(state.overflowMap.keys()).some((k) =>
        k.endsWith(`::${obj.fieldName}`)
      );
      capBox.classList.toggle('capacity-warning', hasAnyOverflow);
    }
  }

  if (isDynPhoto) {
    document.getElementById('propPhotoShape').value = obj.photoShape || 'circle';
    document.getElementById('propPhotoRadius').value = obj.photoRadius ?? 16;
    document
      .getElementById('photoRadiusRow')
      .classList.toggle('hidden', obj.photoShape !== 'rounded');
  }

  if (isDynQr) {
    document.getElementById('propQrSecret').value = obj.qrSecret || '';
    document.getElementById('propQrPrefix').value = obj.qrPrefix || 'CB-2026';
    document.getElementById('propQrColor').value = toHexColor(obj.qrColor || '#0f172a');
    document.getElementById('propQrShowSerial').checked = obj.qrShowSerial !== false;
  }

  if (isText) {
    document.getElementById('propFontFamily').value = obj.fontFamily || 'Inter';
    document.getElementById('propFontSize').value = Math.round(obj.baseFontSize || obj.fontSize || 24);
    document.getElementById('propFillColor').value = toHexColor(obj.fill || '#0f172a');
    document
      .getElementById('btnBold')
      .classList.toggle('active', obj.fontWeight === '700' || obj.fontWeight === 'bold');
    document.getElementById('btnItalic').classList.toggle('active', obj.fontStyle === 'italic');
    document.getElementById('btnAlignLeft').classList.toggle('active', obj.textAlign === 'left');
    document.getElementById('btnAlignCenter').classList.toggle('active', obj.textAlign === 'center');
    document.getElementById('btnAlignRight').classList.toggle('active', obj.textAlign === 'right');
  }

  if (isShape) {
    const isTrans = !obj.fill || obj.fill === 'transparent';
    document.getElementById('propTransparentFill').checked = isTrans;
    document.getElementById('propShapeFill').value = isTrans ? '#ffffff' : toHexColor(obj.fill);
    document.getElementById('propStrokeColor').value = toHexColor(obj.stroke || '#0f172a');
    document.getElementById('propStrokeWidth').value = obj.strokeWidth ?? 2;
    document.getElementById('propOpacity').value = Math.round((obj.opacity ?? 1) * 100);
  }

  document.getElementById('propWidth').value = Math.round(obj.getScaledWidth());
  document.getElementById('propHeight').value = Math.round(obj.getScaledHeight());
}

function toHexColor(color) {
  if (typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)) return color;
  return '#0f172a';
}

/* ============================================================================
 * Spreadsheet Upload & Column Mapping
 * ============================================================================ */
function openColumnMappingModal(headers, rows) {
  state.pendingUpload = { headers, rows };
  document.getElementById('mapSummaryText').textContent =
    `Found ${rows.length} rows and ${headers.length} columns. Verify header mapping below:`;

  const list = document.getElementById('columnMapList');
  list.innerHTML = '';

  const canvasFields = state.columns;
  if (!canvasFields.length) {
    const note = document.createElement('p');
    note.className = 'modal-desc';
    note.textContent = 'No canvas placeholders exist yet — all uploaded columns will be added automatically.';
    list.appendChild(note);
    document.getElementById('chkImportUnmappedCols').checked = true;
  } else {
    canvasFields.forEach((field) => {
      const rowEl = document.createElement('div');
      rowEl.className = 'map-row';

      const lbl = document.createElement('strong');
      lbl.textContent = `{{${field}}}`;

      const sel = document.createElement('select');
      sel.dataset.targetField = field;

      const skipOpt = document.createElement('option');
      skipOpt.value = '';
      skipOpt.textContent = '— Skip / Leave Blank —';
      sel.appendChild(skipOpt);

      let matchedHeader = '';
      headers.forEach((h) => {
        const opt = document.createElement('option');
        opt.value = h;
        opt.textContent = h;
        sel.appendChild(opt);
        if (h.toLowerCase() === field.toLowerCase()) {
          matchedHeader = h;
        }
      });

      sel.value = matchedHeader;
      rowEl.append(lbl, sel);
      list.appendChild(rowEl);
    });
  }

  openModal('modalColumnMap');
}

function applyColumnMapping() {
  if (!state.pendingUpload) return;
  const { headers, rows } = state.pendingUpload;
  const importUnmapped = document.getElementById('chkImportUnmappedCols').checked;

  const mapping = {};
  const usedSourceHeaders = new Set();

  document.querySelectorAll('#columnMapList select').forEach((sel) => {
    const targetField = sel.dataset.targetField;
    if (sel.value) {
      mapping[targetField] = sel.value;
      usedSourceHeaders.add(sel.value);
    }
  });

  if (importUnmapped || !state.columns.length) {
    for (const h of headers) {
      if (!usedSourceHeaders.has(h)) {
        if (h.toLowerCase() === 'photo') {
          engine.addPhotoPlaceholder();
          mapping['Photo'] = h;
        } else {
          engine.addDynamicText(h);
          mapping[h] = h;
        }
      }
    }
    syncColumnsFromCanvas();
  }

  const importedRows = rows.map((srcRow) => {
    const out = {};
    for (const col of state.columns) {
      const srcHeader = mapping[col];
      out[col] = srcHeader ? srcRow[srcHeader] ?? '' : '';
    }
    return out;
  });

  state.rows = importedRows;
  state.pendingUpload = null;
  closeModal('modalColumnMap');
  recalculateOverflowsAndRenderTable();
  if (state.rows.length) setActivePreviewRow(0);
  showToast(`Loaded ${importedRows.length} rows into the table.`, 'success');
}

/* ============================================================================
 * Batch Export Orchestration
 * ============================================================================ */
function initiateExport(kind) {
  if (!state.rows.length) {
    showToast('Add or upload at least 1 row of data before exporting.', 'error');
    return;
  }

  state.pendingExportKind = kind;
  state.exportLimitOverride = null;

  if (state.rows.length > FREE_ROW_LIMIT && !state.isProUnlocked) {
    document.getElementById('passModalDesc').textContent =
      `Your table has ${state.rows.length} rows. Free tier exports up to ${FREE_ROW_LIMIT} rows with zero watermarks. Unlock the ₹199 Event Pass to export all ${state.rows.length} rows, or export the first ${FREE_ROW_LIMIT} free.`;
    document.getElementById('btnExportFirst10').classList.remove('hidden');
    document.getElementById('passFeedback').textContent = '';
    openModal('modalEventPass');
    return;
  }

  proceedAfterLicenseCheck();
}

function proceedAfterLicenseCheck() {
  const targetRows = state.exportLimitOverride
    ? state.rows.slice(0, state.exportLimitOverride)
    : state.rows;

  let warnCount = 0;
  for (const key of state.overflowMap.keys()) {
    const rIdx = Number(key.split('::')[0]);
    if (rIdx < targetRows.length) warnCount += 1;
  }

  if (warnCount > 0) {
    document.getElementById('overflowModalDesc').textContent =
      `${warnCount} cell(s) exceed their placeholder box width. You can enable Auto-Shrink on all text fields automatically, continue anyway, or cancel to adjust the layout.`;
    openModal('modalOverflowWarn');
    return;
  }

  runBatchExport(targetRows);
}

async function runBatchExport(targetRows) {
  const kind = state.pendingExportKind;
  const multiplier = Number(document.getElementById('exportResolution').value) || 3;
  const includeCropMarks = document.getElementById('exportCropMarks').checked;
  const filenameCol = document.getElementById('exportFilenameCol').value;

  state.exportCancelled = false;
  document.getElementById('progressTitle').textContent =
    kind === 'pdf' ? 'Generating Print-Ready A4 PDF...' : 'Generating High-Res PNG ZIP...';
  document.getElementById('progressStatus').textContent = 'Starting batch export...';
  document.getElementById('progressBar').style.width = '0%';
  document.getElementById('progressCounter').textContent = `0 / ${targetRows.length}`;
  openModal('modalProgress');

  const onProgress = (done, total, statusText) => {
    const pct = Math.round((done / Math.max(1, total)) * 100);
    document.getElementById('progressBar').style.width = `${pct}%`;
    document.getElementById('progressCounter').textContent = `${done} / ${total}`;
    document.getElementById('progressStatus').textContent = statusText;
  };

  try {
    let result;
    if (kind === 'pdf') {
      result = await exportBatchPDF({
        engine,
        rows: targetRows,
        photoStore: state.photoStore,
        multiplier,
        includeCropMarks,
        onProgress,
        isCancelled: () => state.exportCancelled,
      });
    } else {
      result = await exportBatchZip({
        engine,
        rows: targetRows,
        photoStore: state.photoStore,
        filenameCol,
        multiplier,
        onProgress,
        isCancelled: () => state.exportCancelled,
      });
    }

    closeModal('modalProgress');
    refreshCanvasPreview();

    if (result?.cancelled) {
      showToast('Export cancelled.');
    } else {
      showToast(`Exported ${targetRows.length} record(s) successfully!`, 'success');
    }
  } catch (err) {
    closeModal('modalProgress');
    refreshCanvasPreview();
    showToast(`Export failed: ${err.message}`, 'error');
  }
}

/* ============================================================================
 * UI Event Binding & Bootstrapping
 * ============================================================================ */
function populatePresets(docType) {
  const sel = document.getElementById('presetSelect');
  sel.innerHTML = '';
  PRESETS[docType].forEach((p) => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.label;
    sel.appendChild(opt);
  });
}

function applySelectedPreset() {
  const docType = document.getElementById('docTypeSelect').value;
  const presetId = document.getElementById('presetSelect').value;
  const preset = PRESETS[docType].find((p) => p.id === presetId) || PRESETS[docType][0];

  engine.setDocumentSize({
    type: docType,
    widthMm: preset.widthMm,
    heightMm: preset.heightMm,
  });
  updateDimLabel();
  fitCanvasZoom();
}

function updateDimLabel() {
  const { widthMm, heightMm } = engine.docSpec;
  document.getElementById('canvasDimLabel').textContent = `${widthMm} × ${heightMm} mm`;
}

function fitCanvasZoom() {
  const z = engine.fitToViewport(document.getElementById('canvasScroll'));
  document.getElementById('zoomLabel').textContent = `${Math.round(z * 100)}%`;
}

function updateBgButtons() {
  const bg = engine.getBackgroundObject();
  const lockBtn = document.getElementById('btnToggleBgLock');
  const remBtn = document.getElementById('btnRemoveBg');
  lockBtn.disabled = !bg;
  remBtn.disabled = !bg;
  if (bg) {
    lockBtn.textContent = bg.bgLocked ? 'Unlock BG' : 'Lock BG';
  }
}

function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });
}

function bindUI() {
  document.getElementById('docTypeSelect').addEventListener('change', (e) => {
    populatePresets(e.target.value);
    applySelectedPreset();
  });
  document.getElementById('presetSelect').addEventListener('change', applySelectedPreset);

  document.getElementById('btnCustomSize').addEventListener('click', () => openModal('modalCustomSize'));
  document.getElementById('btnApplyCustomSize').addEventListener('click', () => {
    const rawW = Number(document.getElementById('customWidth').value);
    const rawH = Number(document.getElementById('customHeight').value);
    const unit = document.getElementById('customUnit').value;
    if (!rawW || !rawH || rawW < 20 || rawH < 20) {
      showToast('Enter valid dimensions (at least 20).', 'error');
      return;
    }
    const widthMm = unit === 'px' ? Number((rawW / 3.78).toFixed(1)) : rawW;
    const heightMm = unit === 'px' ? Number((rawH / 3.78).toFixed(1)) : rawH;
    const docType = document.getElementById('docTypeSelect').value;

    engine.setDocumentSize({ type: docType, widthMm, heightMm });
    updateDimLabel();
    fitCanvasZoom();
    closeModal('modalCustomSize');
  });

  document.getElementById('bgFileInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await readFileAsDataURL(file);
      await engine.setBackgroundImage(dataUrl);
      updateBgButtons();
      showToast('Background image loaded & locked.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
    e.target.value = '';
  });

  document.getElementById('btnToggleBgLock').addEventListener('click', () => {
    engine.toggleBackgroundLock();
    updateBgButtons();
  });

  document.getElementById('btnRemoveBg').addEventListener('click', () => {
    engine.removeBackgroundImage();
    updateBgButtons();
  });

  document.getElementById('canvasBgColor').addEventListener('input', (e) => {
    engine.setCanvasFillColor(e.target.value);
  });

  document.getElementById('btnAddStaticText').addEventListener('click', () => engine.addStaticText());
  document.getElementById('btnAddRect').addEventListener('click', () => engine.addRectangle());
  document.getElementById('btnAddCircle').addEventListener('click', () => engine.addCircle());
  document.getElementById('btnAddLine').addEventListener('click', () => engine.addLine());
  document.getElementById('btnAddDoubleBorder').addEventListener('click', () => engine.addDoubleBorder());

  document.getElementById('staticImgInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await readFileAsDataURL(file);
      await engine.addStaticImage(dataUrl);
    } catch (err) {
      showToast(err.message, 'error');
    }
    e.target.value = '';
  });

  const addFieldAction = () => {
    const inp = document.getElementById('newFieldInput');
    const name = inp.value.trim().replace(/[{}]/g, '');
    if (!name) {
      showToast('Enter a field name such as Name, Role, or ID.', 'error');
      return;
    }
    engine.addDynamicText(name);
    inp.value = '';
    if (state.rows.length === 0) addEmptyRow();
  };

  document.getElementById('btnAddDynamicText').addEventListener('click', addFieldAction);
  document.getElementById('newFieldInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') addFieldAction();
  });

  document.getElementById('btnAddPhotoPlaceholder').addEventListener('click', () => {
    engine.addPhotoPlaceholder();
    if (state.rows.length === 0) addEmptyRow();
  });

  document.getElementById('btnAddQrPlaceholder').addEventListener('click', () => {
    engine.addQrPlaceholder();
    refreshCanvasPreview();
    showToast('Added {{QR}} + Serial. Set your Authority Secret Key in the right panel.');
  });

  document.getElementById('btnUndo').addEventListener('click', () => engine.undo());
  document.getElementById('btnRedo').addEventListener('click', () => engine.redo());
  document.getElementById('btnBringForward').addEventListener('click', () => engine.bringForward());
  document.getElementById('btnSendBackward').addEventListener('click', () => engine.sendBackward());
  document.getElementById('btnCenterH').addEventListener('click', () => engine.centerHorizontal());
  document.getElementById('btnCenterV').addEventListener('click', () => engine.centerVertical());
  document.getElementById('btnLockObj').addEventListener('click', () => {
    const locked = engine.toggleLockActive();
    if (locked !== undefined) showToast(locked ? 'Element locked.' : 'Element unlocked.');
  });
  document.getElementById('btnDeleteObj').addEventListener('click', () => engine.deleteActive());

  window.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      engine.undo();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      engine.redo();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      engine.deleteActive();
    }
  });

  document.getElementById('btnPrevRow').addEventListener('click', () => {
    if (!state.rows.length) return;
    const next = state.activeRowIndex === null ? 0 : Math.max(0, state.activeRowIndex - 1);
    setActivePreviewRow(next);
  });
  document.getElementById('btnNextRow').addEventListener('click', () => {
    if (!state.rows.length) return;
    const next =
      state.activeRowIndex === null ? 0 : Math.min(state.rows.length - 1, state.activeRowIndex + 1);
    setActivePreviewRow(next);
  });
  document.getElementById('btnDesignMode').addEventListener('click', () => setActivePreviewRow(null));
  document.getElementById('btnJumpLongest').addEventListener('click', jumpToLongestRow);
  document.getElementById('btnOverflowBadge').addEventListener('click', jumpToNextOverflow);

  document.getElementById('btnZoomIn').addEventListener('click', () => {
    const z = engine.setZoom(engine.zoom + 0.1);
    document.getElementById('zoomLabel').textContent = `${Math.round(z * 100)}%`;
  });
  document.getElementById('btnZoomOut').addEventListener('click', () => {
    const z = engine.setZoom(engine.zoom - 0.1);
    document.getElementById('zoomLabel').textContent = `${Math.round(z * 100)}%`;
  });
  document.getElementById('btnZoomFit').addEventListener('click', fitCanvasZoom);

  // Properties Panel bindings
  document.getElementById('btnRenameField').addEventListener('click', () => {
    const obj = engine.canvas.getActiveObject();
    if (!obj || obj.customType !== 'dynamic-text') return;
    const oldName = obj.fieldName;
    const newName = document.getElementById('propFieldName').value.trim().replace(/[{}]/g, '');
    if (!newName || newName === oldName) return;

    obj.set({ fieldName: newName });
    if (state.activeRowIndex === null) obj.set({ text: `{{${newName}}}` });
    state.rows.forEach((r) => {
      r[newName] = r[oldName] ?? '';
      delete r[oldName];
    });
    engine.saveHistory();
    syncColumnsFromCanvas();
  });

  document.getElementById('propAutoShrink').addEventListener('change', (e) => {
    const obj = engine.canvas.getActiveObject();
    if (!obj) return;
    obj.set({ autoShrink: e.target.checked });
    engine.saveHistory();
    recalculateOverflowsAndRenderTable();
  });

  document.getElementById('propMultiline').addEventListener('change', (e) => {
    const obj = engine.canvas.getActiveObject();
    if (!obj) return;
    obj.set({ multiline: e.target.checked });
    document.getElementById('maxLinesRow').classList.toggle('hidden', !e.target.checked);
    engine.saveHistory();
    recalculateOverflowsAndRenderTable();
  });

  document.getElementById('propMaxLines').addEventListener('input', (e) => {
    const obj = engine.canvas.getActiveObject();
    if (!obj) return;
    obj.set({ maxLines: Math.max(1, Number(e.target.value) || 2) });
    recalculateOverflowsAndRenderTable();
  });

  document.getElementById('propPhotoShape').addEventListener('change', (e) => {
    const obj = engine.canvas.getActiveObject();
    const radius = Number(document.getElementById('propPhotoRadius').value) || 16;
    engine.updatePhotoShape(obj, e.target.value, radius);
    document.getElementById('photoRadiusRow').classList.toggle('hidden', e.target.value !== 'rounded');
    refreshCanvasPreview();
  });

  document.getElementById('propPhotoRadius').addEventListener('input', (e) => {
    const obj = engine.canvas.getActiveObject();
    const shape = document.getElementById('propPhotoShape').value;
    engine.updatePhotoShape(obj, shape, Number(e.target.value) || 0);
    refreshCanvasPreview();
  });

  document.getElementById('propQrSecret').addEventListener('input', (e) => {
    const obj = engine.canvas.getActiveObject();
    if (!obj || obj.customType !== 'dynamic-qr') return;
    obj.set({ qrSecret: e.target.value });
    refreshCanvasPreview();
  });

  document.getElementById('propQrPrefix').addEventListener('input', (e) => {
    const obj = engine.canvas.getActiveObject();
    if (!obj || obj.customType !== 'dynamic-qr') return;
    obj.set({ qrPrefix: e.target.value });
    refreshCanvasPreview();
  });

  document.getElementById('propQrColor').addEventListener('input', (e) => {
    const obj = engine.canvas.getActiveObject();
    if (!obj || obj.customType !== 'dynamic-qr') return;
    obj.set({ qrColor: e.target.value });
    refreshCanvasPreview();
  });

  document.getElementById('propQrShowSerial').addEventListener('change', (e) => {
    const obj = engine.canvas.getActiveObject();
    if (!obj || obj.customType !== 'dynamic-qr') return;
    obj.set({ qrShowSerial: e.target.checked });
    refreshCanvasPreview();
  });

  document.getElementById('propFontFamily').addEventListener('change', async (e) => {
    const obj = engine.canvas.getActiveObject();
    if (!obj) return;
    const font = e.target.value;
    try {
      await document.fonts.load(`16px "${font}"`);
    } catch {}
    obj.set({ fontFamily: font });
    engine.canvas.requestRenderAll();
    engine.saveHistory();
    recalculateOverflowsAndRenderTable();
  });

  document.getElementById('propFontSize').addEventListener('input', (e) => {
    const obj = engine.canvas.getActiveObject();
    if (!obj) return;
    const size = Math.max(6, Number(e.target.value) || 24);
    obj.set({ fontSize: size, baseFontSize: size });
    engine.canvas.requestRenderAll();
    recalculateOverflowsAndRenderTable();
  });

  document.getElementById('propFillColor').addEventListener('input', (e) => {
    const obj = engine.canvas.getActiveObject();
    if (!obj) return;
    obj.set({ fill: e.target.value });
    engine.canvas.requestRenderAll();
  });

  document.getElementById('btnBold').addEventListener('click', () => {
    const obj = engine.canvas.getActiveObject();
    if (!obj) return;
    const isBold = obj.fontWeight === '700' || obj.fontWeight === 'bold';
    obj.set({ fontWeight: isBold ? '400' : '700' });
    engine.canvas.requestRenderAll();
    recalculateOverflowsAndRenderTable();
  });

  document.getElementById('btnItalic').addEventListener('click', () => {
    const obj = engine.canvas.getActiveObject();
    if (!obj) return;
    obj.set({ fontStyle: obj.fontStyle === 'italic' ? 'normal' : 'italic' });
    engine.canvas.requestRenderAll();
    recalculateOverflowsAndRenderTable();
  });

  ['Left', 'Center', 'Right'].forEach((dir) => {
    document.getElementById(`btnAlign${dir}`).addEventListener('click', () => {
      const obj = engine.canvas.getActiveObject();
      if (!obj) return;
      obj.set({ textAlign: dir.toLowerCase() });
      engine.canvas.requestRenderAll();
      updateSelectedPropertiesPanel(obj);
    });
  });

  document.getElementById('propShapeFill').addEventListener('input', (e) => {
    const obj = engine.canvas.getActiveObject();
    if (!obj) return;
    document.getElementById('propTransparentFill').checked = false;
    obj.set({ fill: e.target.value });
    engine.canvas.requestRenderAll();
  });

  document.getElementById('propTransparentFill').addEventListener('change', (e) => {
    const obj = engine.canvas.getActiveObject();
    if (!obj) return;
    obj.set({
      fill: e.target.checked ? 'transparent' : document.getElementById('propShapeFill').value,
    });
    engine.canvas.requestRenderAll();
  });

  document.getElementById('propStrokeColor').addEventListener('input', (e) => {
    const obj = engine.canvas.getActiveObject();
    if (!obj) return;
    obj.set({ stroke: e.target.value });
    engine.canvas.requestRenderAll();
  });

  document.getElementById('propStrokeWidth').addEventListener('input', (e) => {
    const obj = engine.canvas.getActiveObject();
    if (!obj) return;
    obj.set({ strokeWidth: Math.max(0, Number(e.target.value) || 0) });
    engine.canvas.requestRenderAll();
  });

  document.getElementById('propOpacity').addEventListener('input', (e) => {
    const obj = engine.canvas.getActiveObject();
    if (!obj) return;
    obj.set({ opacity: Math.min(1, Math.max(0.05, Number(e.target.value) / 100)) });
    engine.canvas.requestRenderAll();
  });

  document.getElementById('propWidth').addEventListener('change', (e) => {
    const obj = engine.canvas.getActiveObject();
    if (!obj) return;
    const w = Math.max(10, Number(e.target.value) || 100);
    if (obj.customType === 'dynamic-text' || obj.type === 'textbox') {
      obj.set({ width: w, scaleX: 1 });
    } else {
      obj.set({ scaleX: w / obj.width });
    }
    obj.setCoords();
    engine.canvas.requestRenderAll();
    recalculateOverflowsAndRenderTable();
  });

  document.getElementById('propHeight').addEventListener('change', (e) => {
    const obj = engine.canvas.getActiveObject();
    if (!obj) return;
    const h = Math.max(10, Number(e.target.value) || 40);
    obj.set({ scaleY: h / obj.height });
    obj.setCoords();
    engine.canvas.requestRenderAll();
  });

  // Data Dock Controls
  document.getElementById('btnToggleDock').addEventListener('click', () => {
    const dock = document.getElementById('dataDock');
    dock.classList.toggle('collapsed');
    document.getElementById('btnToggleDock').innerHTML = dock.classList.contains('collapsed')
      ? '&#9652;'
      : '&#9662;';
  });

  document.getElementById('btnAddRow').addEventListener('click', addEmptyRow);

  document.getElementById('btnAddColumn').addEventListener('click', () => {
    document.getElementById('modalColumnName').value = '';
    openModal('modalAddColumn');
    document.getElementById('modalColumnName').focus();
  });

  document.getElementById('btnConfirmAddColumn').addEventListener('click', () => {
    const name = document.getElementById('modalColumnName').value.trim().replace(/[{}]/g, '');
    if (!name) {
      showToast('Enter a valid column name.', 'error');
      return;
    }
    engine.addDynamicText(name);
    if (state.rows.length === 0) addEmptyRow();
    closeModal('modalAddColumn');
  });

  document.getElementById('batchPhotoInput').addEventListener('change', (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;

    let added = 0;
    for (const file of files) {
      const lowerName = file.name.toLowerCase();
      const stem = lowerName.replace(/\.[^.]+$/, '');
      if (state.photoStore.has(lowerName)) {
        URL.revokeObjectURL(state.photoStore.get(lowerName));
      }
      const url = URL.createObjectURL(file);
      state.photoStore.set(lowerName, url);
      state.photoStore.set(stem, url);
      added += 1;
    }

    document.getElementById('photoCountSpan').textContent = String(
      new Set(state.photoStore.values()).size
    );
    renderTable();
    refreshCanvasPreview();
    showToast(`Loaded ${added} photo(s) for headshot matching.`, 'success');
    e.target.value = '';
  });

  document.getElementById('btnDownloadXlsx').addEventListener('click', () => {
    try {
      downloadSpreadsheet(state.columns, state.rows, 'xlsx');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('btnDownloadCsv').addEventListener('click', () => {
    try {
      downloadSpreadsheet(state.columns, state.rows, 'csv');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('spreadsheetUploadInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const { headers, rows } = await parseSpreadsheetFile(file);
      openColumnMappingModal(headers, rows);
    } catch (err) {
      showToast(`Spreadsheet error: ${err.message}`, 'error');
    }
    e.target.value = '';
  });

  document.getElementById('btnApplyColumnMap').addEventListener('click', applyColumnMapping);

  // Authority Verify QR Modal
  document.getElementById('btnOpenVerify').addEventListener('click', () => {
    document.getElementById('verifyResultBox').classList.add('hidden');
    openModal('modalVerifyQr');
  });

  document.getElementById('btnRunVerify').addEventListener('click', async () => {
    const secret = document.getElementById('verifySecretInput').value;
    const token = document.getElementById('verifyTokenInput').value;
    const box = document.getElementById('verifyResultBox');

    const res = await verifyCertificateToken(token, secret);
    box.classList.remove('hidden', 'valid', 'invalid');

    if (res.valid) {
      box.classList.add('valid');
      const rowsHtml = Object.entries(res.fields)
        .map(([k, v]) => `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(v)}</td></tr>`)
        .join('');
      box.innerHTML = `
        <strong>&#10004; VALID — Authentic Untampered Certificate</strong>
        <div><strong>Serial:</strong> <code>${escapeHtml(res.serial)}</code> &nbsp;|&nbsp; <strong>Issued:</strong> ${escapeHtml(res.issuedAt)}</div>
        ${rowsHtml ? `<table class="verify-fields-table"><tbody>${rowsHtml}</tbody></table>` : ''}
      `;
    } else {
      box.classList.add('invalid');
      box.innerHTML = `<strong>&#10008; INVALID / TAMPERED</strong><div>${escapeHtml(res.reason)}</div>`;
    }
  });

  // Export & Monetization Gate buttons
  document.getElementById('btnExportPdf').addEventListener('click', () => initiateExport('pdf'));
  document.getElementById('btnExportZip').addEventListener('click', () => initiateExport('zip'));

  document.getElementById('btnEventPass').addEventListener('click', () => {
    document.getElementById('btnExportFirst10').classList.add('hidden');
    document.getElementById('passFeedback').textContent = state.isProUnlocked
      ? 'Event Pass is active on this browser.'
      : '';
    openModal('modalEventPass');
  });

  document.getElementById('btnVerifyPass').addEventListener('click', async () => {
    const key = document.getElementById('eventPassInput').value;
    const res = await verifyEventPass(key);
    const fb = document.getElementById('passFeedback');
    fb.textContent = res.message;
    fb.className = `pass-feedback ${res.valid ? 'ok' : 'err'}`;
    if (res.valid && state.pendingExportKind) {
      setTimeout(() => {
        closeModal('modalEventPass');
        proceedAfterLicenseCheck();
      }, 600);
    }
  });

  document.getElementById('btnExportFirst10').addEventListener('click', () => {
    state.exportLimitOverride = FREE_ROW_LIMIT;
    closeModal('modalEventPass');
    proceedAfterLicenseCheck();
  });

  document.getElementById('btnEnableAutoShrinkExport').addEventListener('click', () => {
    for (const obj of engine.getDynamicObjects()) {
      if (obj.customType === 'dynamic-text') obj.set({ autoShrink: true });
    }
    closeModal('modalOverflowWarn');
    recalculateOverflowsAndRenderTable();
    const targetRows = state.exportLimitOverride
      ? state.rows.slice(0, state.exportLimitOverride)
      : state.rows;
    runBatchExport(targetRows);
  });

  document.getElementById('btnContinueExportAnyway').addEventListener('click', () => {
    closeModal('modalOverflowWarn');
    const targetRows = state.exportLimitOverride
      ? state.rows.slice(0, state.exportLimitOverride)
      : state.rows;
    runBatchExport(targetRows);
  });

  document.getElementById('btnCancelExport').addEventListener('click', () => {
    state.exportCancelled = true;
  });

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });

  window.addEventListener('beforeunload', () => {
    for (const url of new Set(state.photoStore.values())) {
      URL.revokeObjectURL(url);
    }
  });
}

function init() {
  populatePresets('certificate');
  hydrateEventPass();

  engine = new CanvasEngine('studioCanvas', {
    onSelectionChange: (obj) => updateSelectedPropertiesPanel(obj),
    onFieldsChanged: () => syncColumnsFromCanvas(),
    onLayoutChanged: () => recalculateOverflowsAndRenderTable(),
  });

  bindUI();
  applySelectedPreset();
  syncColumnsFromCanvas();
}

document.addEventListener('DOMContentLoaded', init);
