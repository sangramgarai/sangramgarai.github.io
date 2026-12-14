/**
 * data-export.js
 * Handles CSV/Excel template generation, spreadsheet parsing,
 * stateless CB1 HMAC-SHA256 QR signing & verification,
 * print-ready A4 PDF imposition with vector crop marks, and ZIP PNG batch export.
 */

export function sanitizeFilename(name) {
  return (
    String(name || 'record')
      .trim()
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
      .replace(/\s+/g, '_')
      .slice(0, 80) || 'record'
  );
}

/* ============================================================================
 * Stateless JWT-Style HMAC-SHA256 Signing & Verification (Web Crypto API)
 * Token format: CB1.<base64url(JSON)>.<base64url(16-byte HMAC-SHA256)>
 * ============================================================================ */
function toBase64Url(bytes) {
  let binary = '';
  bytes.forEach((b) => (binary += String.fromCharCode(b)));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function computeHmacSignature(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuffer = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return toBase64Url(new Uint8Array(sigBuffer).slice(0, 16));
}

export function buildSerialNumber(prefix, rowIndex) {
  const cleanPrefix = (prefix || 'CB-2026').trim().toUpperCase();
  const num = String(rowIndex + 1).padStart(4, '0');
  return `${cleanPrefix}-${num}`;
}

export async function signCertificateToken({ rowData, rowIndex, prefix, secret }) {
  const serial = buildSerialNumber(prefix, rowIndex);
  const cleanFields = {};
  for (const [k, v] of Object.entries(rowData || {})) {
    if (k === 'Photo' || k === 'QR') continue;
    if (String(v ?? '').trim() !== '') cleanFields[k] = String(v).trim();
  }

  const payload = {
    s: serial,
    d: cleanFields,
    i: Math.floor(Date.now() / 1000),
  };

  const payloadB64 = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const unsigned = `CB1.${payloadB64}`;
  const sig = secret ? await computeHmacSignature(secret, unsigned) : 'UNSIGNED';

  return {
    serial,
    token: `${unsigned}.${sig}`,
    payload,
  };
}

export async function verifyCertificateToken(tokenString, secret) {
  const raw = String(tokenString || '').trim();
  const parts = raw.split('.');
  if (parts.length !== 3 || parts[0] !== 'CB1') {
    return { valid: false, reason: 'Invalid token format. Expected CB1.<payload>.<signature>.' };
  }
  if (!secret) {
    return { valid: false, reason: 'Please enter the Authority Secret Key.' };
  }

  const [version, payloadB64, providedSig] = parts;
  const expectedSig = await computeHmacSignature(secret, `${version}.${payloadB64}`);

  if (providedSig !== expectedSig) {
    return {
      valid: false,
      reason: 'Signature mismatch — this certificate was either tampered with or signed with a different Secret Key.',
    };
  }

  try {
    const jsonStr = new TextDecoder().decode(fromBase64Url(payloadB64));
    const payload = JSON.parse(jsonStr);
    return {
      valid: true,
      serial: payload.s || '—',
      fields: payload.d || {},
      issuedAt: payload.i ? new Date(payload.i * 1000).toLocaleString() : '—',
    };
  } catch {
    return { valid: false, reason: 'Signature matched, but payload JSON is corrupted.' };
  }
}

/**
 * Renders a crisp QR code + optional Serial Number directly below it as a PNG Data URL
 */
export function renderQrWithSerialDataURL({
  token,
  serial,
  showSerial = true,
  color = '#0f172a',
  sizePx = 320,
}) {
  if (!window.qrcode) {
    throw new Error('qrcode-generator library failed to load.');
  }

  const qr = window.qrcode(0, 'M');
  qr.addData(token);
  qr.make();

  const moduleCount = qr.getModuleCount();
  const quietZone = 2;
  const totalModules = moduleCount + quietZone * 2;
  const qrDrawSize = sizePx;
  const labelHeight = showSerial ? Math.round(sizePx * 0.17) : 0;

  const canvas = document.createElement('canvas');
  canvas.width = qrDrawSize;
  canvas.height = qrDrawSize + labelHeight;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const cellSize = qrDrawSize / totalModules;
  ctx.fillStyle = color;
  for (let r = 0; r < moduleCount; r++) {
    for (let c = 0; c < moduleCount; c++) {
      if (qr.isDark(r, c)) {
        const x = Math.floor((c + quietZone) * cellSize);
        const y = Math.floor((r + quietZone) * cellSize);
        const w = Math.ceil(cellSize);
        ctx.fillRect(x, y, w, w);
      }
    }
  }

  if (showSerial && serial) {
    ctx.fillStyle = color;
    const fontSize = Math.max(12, Math.round(sizePx * 0.085));
    ctx.font = `700 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(serial, qrDrawSize / 2, qrDrawSize + labelHeight / 2);
  }

  return canvas.toDataURL('image/png');
}

/* ============================================================================
 * Spreadsheet Export / Import (SheetJS)
 * ============================================================================ */
export function downloadSpreadsheet(columns, rows, format = 'xlsx') {
  if (!window.XLSX) {
    throw new Error('SheetJS library failed to load.');
  }
  const headers = columns.length ? columns : ['Name'];
  const aoa = [headers];

  if (rows.length) {
    for (const row of rows) {
      aoa.push(headers.map((col) => row[col] ?? ''));
    }
  } else {
    aoa.push(headers.map(() => ''));
  }

  const ws = window.XLSX.utils.aoa_to_sheet(aoa);
  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, ws, 'CertiBadge_Data');

  const ext = format === 'csv' ? 'csv' : 'xlsx';
  window.XLSX.writeFile(wb, `CertiBadge_Data.${ext}`, { bookType: ext });
}

export async function parseSpreadsheetFile(file) {
  if (!window.XLSX) {
    throw new Error('SheetJS library failed to load.');
  }
  const buffer = await file.arrayBuffer();
  const wb = window.XLSX.read(buffer, { type: 'array' });
  const firstSheetName = wb.SheetNames[0];
  if (!firstSheetName) {
    throw new Error('The uploaded spreadsheet contains no sheets.');
  }
  const ws = wb.Sheets[firstSheetName];
  const raw = window.XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });

  if (!raw.length) {
    throw new Error('The uploaded spreadsheet is empty.');
  }

  const headers = raw[0].map((h, i) => String(h || `Column_${i + 1}`).trim());
  const rows = [];
  for (let r = 1; r < raw.length; r++) {
    const arr = raw[r];
    const hasData = arr.some((cell) => String(cell ?? '').trim() !== '');
    if (!hasData) continue;
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = String(arr[idx] ?? '').trim();
    });
    rows.push(obj);
  }

  return { headers, rows };
}

function yieldFrame() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function drawCropMarks(pdf, x, y, w, h, markLen = 4, offset = 1.2) {
  pdf.setDrawColor(100, 116, 139);
  pdf.setLineWidth(0.2);

  pdf.line(x - offset - markLen, y, x - offset, y);
  pdf.line(x, y - offset - markLen, x, y - offset);

  pdf.line(x + w + offset, y, x + w + offset + markLen, y);
  pdf.line(x + w, y - offset - markLen, x + w, y - offset);

  pdf.line(x - offset - markLen, y + h, x - offset, y + h);
  pdf.line(x, y + h + offset, x, y + h + offset + markLen);

  pdf.line(x + w + offset, y + h, x + w + offset + markLen, y + h);
  pdf.line(x + w, y + h + offset, x + w, y + h + offset + markLen);
}

/* ============================================================================
 * Batch PDF & ZIP Export
 * ============================================================================ */
export async function exportBatchPDF({
  engine,
  rows,
  photoStore,
  multiplier = 3,
  includeCropMarks = true,
  onProgress,
  isCancelled,
}) {
  const jsPDFClass = window.jspdf?.jsPDF;
  if (!jsPDFClass) {
    throw new Error('jsPDF library failed to load.');
  }

  const { type, widthMm, heightMm } = engine.docSpec;
  const isCert = type === 'certificate';
  const orientation = isCert && widthMm >= heightMm ? 'landscape' : 'portrait';
  const pageW = orientation === 'landscape' ? 297 : 210;
  const pageH = orientation === 'landscape' ? 210 : 297;

  const pdf = new jsPDFClass({
    orientation,
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  if (isCert) {
    const margin = includeCropMarks ? 6 : 0;
    const availW = pageW - margin * 2;
    const availH = pageH - margin * 2;
    const scale = Math.min(availW / widthMm, availH / heightMm);
    const drawW = widthMm * scale;
    const drawH = heightMm * scale;
    const x = (pageW - drawW) / 2;
    const y = (pageH - drawH) / 2;

    for (let i = 0; i < rows.length; i++) {
      if (isCancelled?.()) return { cancelled: true };
      if (i > 0) pdf.addPage('a4', orientation);

      onProgress?.(i + 1, rows.length, `Rendering certificate ${i + 1} of ${rows.length}...`);
      const dataUrl = await engine.renderRowToDataURL(rows[i], photoStore, multiplier, i);
      pdf.addImage(dataUrl, 'PNG', x, y, drawW, drawH, undefined, 'FAST');

      if (includeCropMarks) {
        drawCropMarks(pdf, x, y, drawW, drawH);
      }
      await yieldFrame();
    }
  } else {
    const margin = 10;
    const gap = includeCropMarks ? 8 : 4;
    const cols = Math.max(1, Math.floor((pageW - margin * 2 + gap) / (widthMm + gap)));
    const rowsPerPage = Math.max(1, Math.floor((pageH - margin * 2 + gap) / (heightMm + gap)));
    const perPage = cols * rowsPerPage;

    const totalGridW = cols * widthMm + (cols - 1) * gap;
    const totalGridH = rowsPerPage * heightMm + (rowsPerPage - 1) * gap;
    const startX = (pageW - totalGridW) / 2;
    const startY = (pageH - totalGridH) / 2;

    for (let i = 0; i < rows.length; i++) {
      if (isCancelled?.()) return { cancelled: true };
      const slot = i % perPage;
      if (i > 0 && slot === 0) {
        pdf.addPage('a4', 'portrait');
      }

      const colIdx = slot % cols;
      const rowIdx = Math.floor(slot / cols);
      const x = startX + colIdx * (widthMm + gap);
      const y = startY + rowIdx * (heightMm + gap);

      onProgress?.(
        i + 1,
        rows.length,
        `Imposing badge ${i + 1} of ${rows.length} (${cols}×${rowsPerPage} per A4 sheet)...`
      );

      const dataUrl = await engine.renderRowToDataURL(rows[i], photoStore, multiplier, i);
      pdf.addImage(dataUrl, 'PNG', x, y, widthMm, heightMm, undefined, 'FAST');

      if (includeCropMarks) {
        drawCropMarks(pdf, x, y, widthMm, heightMm, 3.5, 1);
      }
      await yieldFrame();
    }
  }

  pdf.save(`CertiBadge_${type}_${rows.length}x.pdf`);
  return { cancelled: false, count: rows.length };
}

export async function exportBatchZip({
  engine,
  rows,
  photoStore,
  filenameCol,
  multiplier = 3,
  onProgress,
  isCancelled,
}) {
  if (!window.JSZip) {
    throw new Error('JSZip library failed to load.');
  }

  const zip = new window.JSZip();
  const usedNames = new Map();

  for (let i = 0; i < rows.length; i++) {
    if (isCancelled?.()) return { cancelled: true };

    const rawName = filenameCol && rows[i][filenameCol] ? rows[i][filenameCol] : `Record_${i + 1}`;
    const baseName = sanitizeFilename(rawName);
    const seen = usedNames.get(baseName.toLowerCase()) || 0;
    usedNames.set(baseName.toLowerCase(), seen + 1);
    const finalName = seen === 0 ? `${baseName}.png` : `${baseName}_${seen + 1}.png`;

    onProgress?.(i + 1, rows.length, `Rendering ${finalName} (${i + 1} / ${rows.length})...`);

    const dataUrl = await engine.renderRowToDataURL(rows[i], photoStore, multiplier, i);
    const base64Data = dataUrl.split(',')[1];
    zip.file(finalName, base64Data, { base64: true });

    await yieldFrame();
  }

  onProgress?.(rows.length, rows.length, 'Compressing ZIP archive...');
  const blob = await zip.generateAsync({ type: 'blob' });
  const blobUrl = URL.createObjectURL(blob);

  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = `CertiBadge_PNGs_${rows.length}x.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();

  setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
  return { cancelled: false, count: rows.length };
}
