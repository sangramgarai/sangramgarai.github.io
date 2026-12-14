import * as fabric from 'https://cdn.jsdelivr.net/npm/fabric@7.4.0/+esm';
import { signCertificateToken, renderQrWithSerialDataURL } from './data-export.js';

const CUSTOM_PROPS = [
  'customType',
  'fieldName',
  'autoShrink',
  'multiline',
  'maxLines',
  'baseFontSize',
  'photoShape',
  'photoRadius',
  'qrSecret',
  'qrPrefix',
  'qrColor',
  'qrShowSerial',
  'isBackground',
  'bgLocked',
];

const AVG_CHAR_SAMPLE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 ';

export class CanvasEngine {
  constructor(canvasId, callbacks = {}) {
    this.callbacks = callbacks;
    this.measureCtx = document.createElement('canvas').getContext('2d');
    this.zoom = 1;
    this.isExporting = false;
    this.isRestoringHistory = false;
    this.undoStack = [];
    this.redoStack = [];
    this.maxHistory = 40;

    this.docSpec = {
      type: 'certificate',
      widthMm: 297,
      heightMm: 210,
      widthPx: 1122,
      heightPx: 794,
    };

    this.previewRowIndex = null;
    this.overflowFieldsOnCanvas = new Set();
    this.activePhotoOverlays = [];

    this.canvas = new fabric.Canvas(canvasId, {
      width: this.docSpec.widthPx,
      height: this.docSpec.heightPx,
      backgroundColor: '#ffffff',
      preserveObjectStacking: true,
      selection: true,
    });

    this._bindEvents();
    this.saveHistory();
  }

  _bindEvents() {
    const c = this.canvas;

    c.on('selection:created', () => this._notifySelection());
    c.on('selection:updated', () => this._notifySelection());
    c.on('selection:cleared', () => this._notifySelection());

    c.on('object:scaling', (e) => {
      const obj = e.target;
      if (!obj) return;
      if (obj.customType === 'dynamic-text' || obj.type === 'textbox') {
        const newWidth = Math.max(40, Math.round(obj.width * obj.scaleX));
        obj.set({
          width: newWidth,
          scaleX: 1,
          scaleY: 1,
        });
        obj.setCoords();
        this.callbacks.onLayoutChanged?.();
      }
    });

    c.on('object:modified', () => {
      if (!this.isRestoringHistory) {
        this.saveHistory();
      }
      this.callbacks.onLayoutChanged?.();
      this._notifySelection();
    });

    c.on('object:added', (e) => {
      if (e.target?.isPhotoOverlay) return;
      if (!this.isRestoringHistory) {
        this.callbacks.onFieldsChanged?.();
      }
    });

    c.on('object:removed', (e) => {
      if (e.target?.isPhotoOverlay) return;
      if (!this.isRestoringHistory) {
        this.callbacks.onFieldsChanged?.();
      }
    });

    c.on('after:render', () => {
      if (this.isExporting) return;
      const ctx = c.getContext();
      ctx.save();
      const objs = c.getObjects();
      for (const obj of objs) {
        if (
          obj.customType !== 'dynamic-text' &&
          obj.customType !== 'dynamic-photo' &&
          obj.customType !== 'dynamic-qr'
        ) {
          continue;
        }
        const rect = obj.getBoundingRect();
        const isOverflow =
          obj.customType === 'dynamic-text' &&
          this.overflowFieldsOnCanvas.has(obj.fieldName);

        if (isOverflow) {
          ctx.fillStyle = 'rgba(239, 68, 68, 0.28)';
          ctx.fillRect(rect.left, rect.top, rect.width, rect.height);
          ctx.strokeStyle = '#ef4444';
          ctx.lineWidth = 2;
          ctx.setLineDash([]);
          ctx.strokeRect(rect.left, rect.top, rect.width, rect.height);
        } else {
          ctx.strokeStyle =
            obj.customType === 'dynamic-photo'
              ? 'rgba(15, 118, 110, 0.65)'
              : obj.customType === 'dynamic-qr'
              ? 'rgba(15, 23, 42, 0.55)'
              : 'rgba(37, 99, 235, 0.45)';
          ctx.lineWidth = 1;
          ctx.setLineDash([5, 4]);
          ctx.strokeRect(rect.left, rect.top, rect.width, rect.height);
        }
      }
      ctx.restore();
    });
  }

  _notifySelection() {
    const active = this.canvas.getActiveObject();
    this.callbacks.onSelectionChange?.(active || null);
  }

  setDocumentSize({ type, widthMm, heightMm }) {
    const pxPerMm = type === 'badge' ? 5.5 : 3.78;
    const widthPx = Math.max(180, Math.round(widthMm * pxPerMm));
    const heightPx = Math.max(180, Math.round(heightMm * pxPerMm));

    this.docSpec = { type, widthMm, heightMm, widthPx, heightPx };
    this.canvas.setDimensions({ width: widthPx, height: heightPx });

    const bg = this.getBackgroundObject();
    if (bg) {
      this._fitBackgroundObject(bg);
    }

    this.canvas.requestRenderAll();
    this.saveHistory();
    this.callbacks.onLayoutChanged?.();
  }

  setCanvasFillColor(hex) {
    this.canvas.backgroundColor = hex;
    this.canvas.requestRenderAll();
    this.saveHistory();
  }

  setZoom(scale) {
    this.zoom = Math.max(0.25, Math.min(2.5, scale));
    const wrapper = document.getElementById('canvasWrapper');
    if (wrapper) {
      wrapper.style.transform = `scale(${this.zoom})`;
    }
    return this.zoom;
  }

  fitToViewport(scrollEl) {
    if (!scrollEl) return 1;
    const pad = 48;
    const availW = Math.max(200, scrollEl.clientWidth - pad);
    const availH = Math.max(200, scrollEl.clientHeight - pad);
    const ratio = Math.min(availW / this.docSpec.widthPx, availH / this.docSpec.heightPx, 1);
    return this.setZoom(Number(ratio.toFixed(2)));
  }

  async _loadFabricImage(src) {
    const ImgClass = fabric.FabricImage || fabric.Image;
    return await ImgClass.fromURL(src, { crossOrigin: 'anonymous' });
  }

  getBackgroundObject() {
    return this.canvas.getObjects().find((o) => o.isBackground === true) || null;
  }

  _fitBackgroundObject(img) {
    const scaleX = this.docSpec.widthPx / img.width;
    const scaleY = this.docSpec.heightPx / img.height;
    const scale = Math.max(scaleX, scaleY);
    img.set({
      originX: 'left',
      originY: 'top',
      left: (this.docSpec.widthPx - img.width * scale) / 2,
      top: (this.docSpec.heightPx - img.height * scale) / 2,
      scaleX: scale,
      scaleY: scale,
    });
    img.setCoords();
  }

  async setBackgroundImage(dataUrl) {
    const existing = this.getBackgroundObject();
    if (existing) this.canvas.remove(existing);

    const img = await this._loadFabricImage(dataUrl);
    img.set({
      isBackground: true,
      bgLocked: true,
      selectable: false,
      evented: false,
    });
    this._fitBackgroundObject(img);
    this.canvas.add(img);
    this.canvas.sendObjectToBack(img);
    this.canvas.requestRenderAll();
    this.saveHistory();
    return true;
  }

  toggleBackgroundLock() {
    const bg = this.getBackgroundObject();
    if (!bg) return null;
    const nextLocked = !bg.bgLocked;
    bg.set({
      bgLocked: nextLocked,
      selectable: !nextLocked,
      evented: !nextLocked,
    });
    if (nextLocked) {
      this.canvas.discardActiveObject();
    } else {
      this.canvas.setActiveObject(bg);
    }
    this.canvas.requestRenderAll();
    return nextLocked;
  }

  removeBackgroundImage() {
    const bg = this.getBackgroundObject();
    if (!bg) return;
    this.canvas.remove(bg);
    this.canvas.requestRenderAll();
    this.saveHistory();
  }

  addStaticText() {
    const tb = new fabric.Textbox('Static Heading', {
      left: Math.round(this.docSpec.widthPx * 0.2),
      top: Math.round(this.docSpec.heightPx * 0.18),
      width: Math.round(this.docSpec.widthPx * 0.6),
      fontFamily: 'Playfair Display',
      fontSize: this.docSpec.type === 'badge' ? 24 : 42,
      fontWeight: '700',
      fill: '#0f172a',
      textAlign: 'center',
      originX: 'left',
      originY: 'top',
      customType: 'static-text',
    });
    this._addAndSelect(tb);
  }

  addRectangle() {
    const rect = new fabric.Rect({
      left: Math.round(this.docSpec.widthPx * 0.25),
      top: Math.round(this.docSpec.heightPx * 0.25),
      width: Math.round(this.docSpec.widthPx * 0.35),
      height: Math.round(this.docSpec.heightPx * 0.2),
      fill: '#e2e8f0',
      stroke: '#334155',
      strokeWidth: 2,
      rx: 6,
      ry: 6,
      originX: 'left',
      originY: 'top',
      customType: 'shape',
    });
    this._addAndSelect(rect);
  }

  addCircle() {
    const r = Math.round(Math.min(this.docSpec.widthPx, this.docSpec.heightPx) * 0.12);
    const circle = new fabric.Circle({
      left: Math.round(this.docSpec.widthPx * 0.4),
      top: Math.round(this.docSpec.heightPx * 0.35),
      radius: r,
      fill: '#e2e8f0',
      stroke: '#334155',
      strokeWidth: 2,
      originX: 'left',
      originY: 'top',
      customType: 'shape',
    });
    this._addAndSelect(circle);
  }

  addLine() {
    const w = Math.round(this.docSpec.widthPx * 0.45);
    const y = Math.round(this.docSpec.heightPx * 0.5);
    const x = Math.round((this.docSpec.widthPx - w) / 2);
    const line = new fabric.Line([x, y, x + w, y], {
      stroke: '#334155',
      strokeWidth: 3,
      originX: 'left',
      originY: 'top',
      customType: 'shape',
    });
    this._addAndSelect(line);
  }

  addDoubleBorder() {
    const padOuter = Math.round(Math.min(this.docSpec.widthPx, this.docSpec.heightPx) * 0.04);
    const padInner = padOuter + 10;

    const outer = new fabric.Rect({
      left: padOuter,
      top: padOuter,
      width: this.docSpec.widthPx - padOuter * 2,
      height: this.docSpec.heightPx - padOuter * 2,
      fill: 'transparent',
      stroke: '#1e3a8a',
      strokeWidth: 4,
      originX: 'left',
      originY: 'top',
      customType: 'shape',
    });

    const inner = new fabric.Rect({
      left: padInner,
      top: padInner,
      width: this.docSpec.widthPx - padInner * 2,
      height: this.docSpec.heightPx - padInner * 2,
      fill: 'transparent',
      stroke: '#b45309',
      strokeWidth: 1.5,
      originX: 'left',
      originY: 'top',
      customType: 'shape',
    });

    this.canvas.add(outer, inner);
    this.canvas.setActiveObject(outer);
    this.canvas.requestRenderAll();
    this.saveHistory();
  }

  async addStaticImage(dataUrl) {
    const img = await this._loadFabricImage(dataUrl);
    const maxDim = Math.min(this.docSpec.widthPx, this.docSpec.heightPx) * 0.25;
    const scale = Math.min(maxDim / img.width, maxDim / img.height, 1);
    img.set({
      left: Math.round(this.docSpec.widthPx * 0.1),
      top: Math.round(this.docSpec.heightPx * 0.1),
      scaleX: scale,
      scaleY: scale,
      originX: 'left',
      originY: 'top',
      customType: 'static-image',
    });
    this._addAndSelect(img);
  }

  addDynamicText(fieldName) {
    const cleanName = fieldName.trim().replace(/[{}]/g, '');
    if (!cleanName) return null;

    const existing = this.getDynamicObjects().find(
      (o) => o.fieldName.toLowerCase() === cleanName.toLowerCase()
    );
    if (existing) {
      this.canvas.setActiveObject(existing);
      this.canvas.requestRenderAll();
      return existing;
    }

    const existingCount = this.getDynamicObjects().length;
    const defaultSize = this.docSpec.type === 'badge' ? 22 : 38;
    const boxW = Math.round(this.docSpec.widthPx * 0.55);
    const offsetY = (existingCount % 6) * 42;

    const tb = new fabric.Textbox(`{{${cleanName}}}`, {
      left: Math.round((this.docSpec.widthPx - boxW) / 2),
      top: Math.round(this.docSpec.heightPx * 0.36 + offsetY),
      width: boxW,
      fontFamily: 'Montserrat',
      fontSize: defaultSize,
      baseFontSize: defaultSize,
      fontWeight: '600',
      fontStyle: 'normal',
      fill: '#0f172a',
      textAlign: 'center',
      originX: 'left',
      originY: 'top',
      splitByGrapheme: false,
      customType: 'dynamic-text',
      fieldName: cleanName,
      autoShrink: false,
      multiline: false,
      maxLines: 2,
    });

    this._addAndSelect(tb);
    this.callbacks.onFieldsChanged?.();
    this.callbacks.onLayoutChanged?.();
    return tb;
  }

  addPhotoPlaceholder() {
    const existing = this.getDynamicObjects().find((o) => o.customType === 'dynamic-photo');
    if (existing) {
      this.canvas.setActiveObject(existing);
      this.canvas.requestRenderAll();
      return existing;
    }

    const size = Math.round(Math.min(this.docSpec.widthPx, this.docSpec.heightPx) * 0.36);
    const rect = new fabric.Rect({
      left: Math.round((this.docSpec.widthPx - size) / 2),
      top: Math.round(this.docSpec.heightPx * 0.14),
      width: size,
      height: size,
      rx: size / 2,
      ry: size / 2,
      fill: '#e2e8f0',
      stroke: '#0f766e',
      strokeWidth: 2,
      originX: 'left',
      originY: 'top',
      customType: 'dynamic-photo',
      fieldName: 'Photo',
      photoShape: 'circle',
      photoRadius: 16,
    });

    this._addAndSelect(rect);
    this.callbacks.onFieldsChanged?.();
    return rect;
  }

  addQrPlaceholder() {
    const existing = this.getDynamicObjects().find((o) => o.customType === 'dynamic-qr');
    if (existing) {
      this.canvas.setActiveObject(existing);
      this.canvas.requestRenderAll();
      return existing;
    }

    const size = Math.round(Math.min(this.docSpec.widthPx, this.docSpec.heightPx) * 0.22);
    const rect = new fabric.Rect({
      left: Math.round(this.docSpec.widthPx - size - 36),
      top: Math.round(this.docSpec.heightPx - size * 1.17 - 36),
      width: size,
      height: Math.round(size * 1.17),
      fill: '#f8fafc',
      stroke: '#0f172a',
      strokeWidth: 2,
      originX: 'left',
      originY: 'top',
      customType: 'dynamic-qr',
      fieldName: 'QR',
      qrSecret: '',
      qrPrefix: 'CB-2026',
      qrColor: '#0f172a',
      qrShowSerial: true,
    });

    this._addAndSelect(rect);
    this.callbacks.onLayoutChanged?.();
    return rect;
  }

  updatePhotoShape(obj, shape, radius = 16) {
    if (!obj || obj.customType !== 'dynamic-photo') return;
    const w = obj.getScaledWidth();
    const h = obj.getScaledHeight();
    let rx = 0;
    let ry = 0;
    if (shape === 'circle') {
      rx = Math.min(w, h) / 2 / obj.scaleX;
      ry = Math.min(w, h) / 2 / obj.scaleY;
    } else if (shape === 'rounded') {
      rx = radius / obj.scaleX;
      ry = radius / obj.scaleY;
    }
    obj.set({ photoShape: shape, photoRadius: radius, rx, ry });
    this.canvas.requestRenderAll();
    this.saveHistory();
  }

  _addAndSelect(obj) {
    this.canvas.add(obj);
    this.canvas.setActiveObject(obj);
    this.canvas.requestRenderAll();
    this.saveHistory();
  }

  getDynamicObjects() {
    return this.canvas
      .getObjects()
      .filter(
        (o) =>
          o.customType === 'dynamic-text' ||
          o.customType === 'dynamic-photo' ||
          o.customType === 'dynamic-qr'
      );
  }

  _buildFontString(obj, fontSizeOverride) {
    const style = obj.fontStyle === 'italic' ? 'italic' : 'normal';
    const weight = obj.fontWeight || '400';
    const size = fontSizeOverride || obj.baseFontSize || obj.fontSize || 24;
    const family = obj.fontFamily || 'Inter';
    return `${style} ${weight} ${size}px "${family}", sans-serif`;
  }

  getFieldCapacity(obj) {
    if (!obj || obj.customType !== 'dynamic-text') return null;
    const boxWidth = Math.max(10, Math.round(obj.width * (obj.scaleX || 1)));
    const baseSize = obj.baseFontSize || obj.fontSize || 24;
    this.measureCtx.font = this._buildFontString(obj, baseSize);
    const avgCharWidth = this.measureCtx.measureText(AVG_CHAR_SAMPLE).width / AVG_CHAR_SAMPLE.length;
    const lines = obj.multiline ? Math.max(1, Number(obj.maxLines) || 2) : 1;
    const maxChars = Math.max(1, Math.floor(boxWidth / Math.max(1, avgCharWidth)) * lines);

    return {
      fieldName: obj.fieldName,
      boxWidth,
      avgCharWidth,
      lines,
      maxChars,
      autoShrink: Boolean(obj.autoShrink),
    };
  }

  getAllCapacities() {
    const map = {};
    for (const obj of this.getDynamicObjects()) {
      if (obj.customType === 'dynamic-text') {
        map[obj.fieldName] = this.getFieldCapacity(obj);
      }
    }
    return map;
  }

  checkValueOverflow(obj, rawValue) {
    if (!obj || obj.customType !== 'dynamic-text') return null;
    if (obj.autoShrink) return null;

    const value = String(rawValue ?? '').trim();
    if (!value) return null;

    const cap = this.getFieldCapacity(obj);
    const baseSize = obj.baseFontSize || obj.fontSize || 24;
    this.measureCtx.font = this._buildFontString(obj, baseSize);

    let exceedsPixels = false;
    if (!obj.multiline) {
      const measuredW = this.measureCtx.measureText(value).width;
      exceedsPixels = measuredW > cap.boxWidth - 2;
    } else {
      const words = value.split(/\s+/);
      let lineCount = 1;
      let currentLine = '';
      for (const word of words) {
        const wordW = this.measureCtx.measureText(word).width;
        if (wordW > cap.boxWidth - 2) {
          exceedsPixels = true;
          break;
        }
        const candidate = currentLine ? `${currentLine} ${word}` : word;
        if (this.measureCtx.measureText(candidate).width > cap.boxWidth - 2) {
          lineCount += 1;
          currentLine = word;
        } else {
          currentLine = candidate;
        }
      }
      if (lineCount > cap.lines) exceedsPixels = true;
    }

    const exceedsChars = value.length > cap.maxChars;
    if (exceedsPixels || exceedsChars) {
      const reason = exceedsPixels
        ? `Too long: ${value.length} chars — exceeds box width (max ~${cap.maxChars} chars)`
        : `Too long: ${value.length} chars — exceeds estimated ${cap.maxChars}-char limit`;
      return { overflow: true, reason, charCount: value.length, maxChars: cap.maxChars };
    }
    return null;
  }

  _clearPhotoOverlays() {
    for (const overlay of this.activePhotoOverlays) {
      this.canvas.remove(overlay);
    }
    this.activePhotoOverlays = [];
  }

  async applyRowPreview(rowData, photoStore, overflowSet = new Set(), rowIndex = 0) {
    this._clearPhotoOverlays();
    this.overflowFieldsOnCanvas = overflowSet;

    const dynamicObjs = this.getDynamicObjects();

    for (const obj of dynamicObjs) {
      if (obj.customType === 'dynamic-text') {
        const baseSize = obj.baseFontSize || obj.fontSize || 24;
        if (!rowData) {
          obj.set({ text: `{{${obj.fieldName}}}`, fontSize: baseSize });
        } else {
          const val = String(rowData[obj.fieldName] ?? '');
          const displayVal = val || `{{${obj.fieldName}}}`;
          let finalFontSize = baseSize;

          if (obj.autoShrink && val) {
            finalFontSize = this._computeAutoShrinkSize(obj, val, baseSize);
          }
          obj.set({ text: displayVal, fontSize: finalFontSize });
        }
        obj.setCoords();
      }

      if (obj.customType === 'dynamic-photo') {
        const key = rowData ? String(rowData[obj.fieldName] ?? '').trim() : '';
        const photoUrl = key ? this._resolvePhotoUrl(key, photoStore) : null;

        if (photoUrl) {
          try {
            const img = await this._loadFabricImage(photoUrl);
            const targetW = obj.getScaledWidth();
            const targetH = obj.getScaledHeight();
            const scale = Math.max(targetW / img.width, targetH / img.height);

            const left = obj.left + (targetW - img.width * scale) / 2;
            const top = obj.top + (targetH - img.height * scale) / 2;

            let clipPath;
            if (obj.photoShape === 'circle') {
              const r = Math.min(targetW, targetH) / 2;
              clipPath = new fabric.Circle({
                radius: r,
                left: obj.left + targetW / 2 - r,
                top: obj.top + targetH / 2 - r,
                originX: 'left',
                originY: 'top',
                absolutePositioned: true,
              });
            } else {
              const rad = obj.photoShape === 'rounded' ? Number(obj.photoRadius || 16) : 0;
              clipPath = new fabric.Rect({
                left: obj.left,
                top: obj.top,
                width: targetW,
                height: targetH,
                rx: rad,
                ry: rad,
                originX: 'left',
                originY: 'top',
                absolutePositioned: true,
              });
            }

            img.set({
              left,
              top,
              scaleX: scale,
              scaleY: scale,
              originX: 'left',
              originY: 'top',
              clipPath,
              selectable: false,
              evented: false,
              isPhotoOverlay: true,
            });

            obj.set({ opacity: 0.01 });
            this.canvas.add(img);
            this.activePhotoOverlays.push(img);
          } catch {
            obj.set({ opacity: 1 });
          }
        } else {
          obj.set({ opacity: 1 });
        }
      }

      if (obj.customType === 'dynamic-qr') {
        try {
          const previewData = rowData || { Sample: 'Preview' };
          const { serial, token } = await signCertificateToken({
            rowData: previewData,
            rowIndex,
            prefix: obj.qrPrefix || 'CB-2026',
            secret: obj.qrSecret || '',
          });

          const qrDataUrl = renderQrWithSerialDataURL({
            token,
            serial,
            showSerial: obj.qrShowSerial !== false,
            color: obj.qrColor || '#0f172a',
            sizePx: 360,
          });

          const img = await this._loadFabricImage(qrDataUrl);
          const targetW = obj.getScaledWidth();
          const targetH = obj.getScaledHeight();

          img.set({
            left: obj.left,
            top: obj.top,
            scaleX: targetW / img.width,
            scaleY: targetH / img.height,
            originX: 'left',
            originY: 'top',
            selectable: false,
            evented: false,
            isPhotoOverlay: true,
          });

          obj.set({ opacity: 0.01 });
          this.canvas.add(img);
          this.activePhotoOverlays.push(img);
        } catch {
          obj.set({ opacity: 1 });
        }
      }
    }

    this.canvas.requestRenderAll();
  }

  _resolvePhotoUrl(key, photoStore) {
    if (!photoStore || !key) return null;
    const lower = key.toLowerCase();
    if (photoStore.has(lower)) return photoStore.get(lower);
    const stem = lower.replace(/\.[^.]+$/, '');
    if (photoStore.has(stem)) return photoStore.get(stem);
    return null;
  }

  _computeAutoShrinkSize(obj, text, baseSize) {
    const boxW = Math.max(10, Math.round(obj.width * (obj.scaleX || 1))) - 4;
    const minSize = 8;
    let size = baseSize;

    while (size > minSize) {
      this.measureCtx.font = this._buildFontString(obj, size);
      if (!obj.multiline) {
        if (this.measureCtx.measureText(text).width <= boxW) break;
      } else {
        const words = text.split(/\s+/);
        let lines = 1;
        let line = '';
        let tooWideWord = false;
        for (const w of words) {
          if (this.measureCtx.measureText(w).width > boxW) {
            tooWideWord = true;
            break;
          }
          const cand = line ? `${line} ${w}` : w;
          if (this.measureCtx.measureText(cand).width > boxW) {
            lines += 1;
            line = w;
          } else {
            line = cand;
          }
        }
        if (!tooWideWord && lines <= (Number(obj.maxLines) || 2)) break;
      }
      size -= 1;
    }
    return size;
  }

  async renderRowToDataURL(rowData, photoStore, multiplier = 3, rowIndex = 0) {
    const prevActive = this.canvas.getActiveObject();
    this.canvas.discardActiveObject();
    this.isExporting = true;

    await this.applyRowPreview(rowData, photoStore, new Set(), rowIndex);
    this.canvas.renderAll();

    const dataUrl = this.canvas.toDataURL({
      format: 'png',
      multiplier,
      enableRetinaScaling: false,
    });

    this.isExporting = false;
    if (prevActive) {
      this.canvas.setActiveObject(prevActive);
    }
    return dataUrl;
  }

  bringForward() {
    const obj = this.canvas.getActiveObject();
    if (!obj || obj.isBackground) return;
    this.canvas.bringObjectForward(obj);
    this.canvas.requestRenderAll();
    this.saveHistory();
  }

  sendBackward() {
    const obj = this.canvas.getActiveObject();
    if (!obj || obj.isBackground) return;
    this.canvas.sendObjectBackwards(obj);
    const bg = this.getBackgroundObject();
    if (bg) this.canvas.sendObjectToBack(bg);
    this.canvas.requestRenderAll();
    this.saveHistory();
  }

  centerHorizontal() {
    const obj = this.canvas.getActiveObject();
    if (!obj || obj.isBackground) return;
    obj.set({ left: (this.docSpec.widthPx - obj.getScaledWidth()) / 2 });
    obj.setCoords();
    this.canvas.requestRenderAll();
    this.saveHistory();
  }

  centerVertical() {
    const obj = this.canvas.getActiveObject();
    if (!obj || obj.isBackground) return;
    obj.set({ top: (this.docSpec.heightPx - obj.getScaledHeight()) / 2 });
    obj.setCoords();
    this.canvas.requestRenderAll();
    this.saveHistory();
  }

  toggleLockActive() {
    const obj = this.canvas.getActiveObject();
    if (!obj) return;
    const locked = !obj.lockMovementX;
    obj.set({
      lockMovementX: locked,
      lockMovementY: locked,
      lockScalingX: locked,
      lockScalingY: locked,
      lockRotation: locked,
      hasControls: !locked,
    });
    this.canvas.requestRenderAll();
    this.saveHistory();
    return locked;
  }

  deleteActive() {
    const active = this.canvas.getActiveObjects();
    if (!active.length) return;
    for (const obj of active) {
      if (!obj.isBackground) {
        this.canvas.remove(obj);
      }
    }
    this.canvas.discardActiveObject();
    this.canvas.requestRenderAll();
    this.saveHistory();
    this.callbacks.onFieldsChanged?.();
    this.callbacks.onLayoutChanged?.();
  }

  saveHistory() {
    if (this.isRestoringHistory) return;
    const overlays = [...this.activePhotoOverlays];
    overlays.forEach((o) => this.canvas.remove(o));

    const snapshot = JSON.stringify(this.canvas.toObject(CUSTOM_PROPS));

    overlays.forEach((o) => this.canvas.add(o));

    if (this.undoStack[this.undoStack.length - 1] === snapshot) return;
    this.undoStack.push(snapshot);
    if (this.undoStack.length > this.maxHistory) this.undoStack.shift();
    this.redoStack = [];
  }

  async undo() {
    if (this.undoStack.length <= 1) return;
    const current = this.undoStack.pop();
    this.redoStack.push(current);
    await this._restoreSnapshot(this.undoStack[this.undoStack.length - 1]);
  }

  async redo() {
    if (!this.redoStack.length) return;
    const next = this.redoStack.pop();
    this.undoStack.push(next);
    await this._restoreSnapshot(next);
  }

  async _restoreSnapshot(snapshot) {
    this.isRestoringHistory = true;
    this._clearPhotoOverlays();
    await this.canvas.loadFromJSON(JSON.parse(snapshot));
    this.canvas.requestRenderAll();
    this.isRestoringHistory = false;
    this.callbacks.onFieldsChanged?.();
    this.callbacks.onLayoutChanged?.();
    this._notifySelection();
  }
}
