(() => {
  'use strict';

  /* =========================================================================
   * Constants & Platform Detection
   * ========================================================================= */
  const STORAGE_KEY = 'photosort_settings_v1';
  const IDB_NAME = 'PhotoSortDB';
  const IDB_STORE = 'sorted_files';
  const SUPPORTED_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif']);
  const SWIPE_DIRECTIONS = ['↑ Up', '↓ Down', '← Left', '→ Right'];

  const HAS_FSA = typeof window.showDirectoryPicker === 'function';
  const IS_MOBILE =
    window.matchMedia('(pointer: coarse)').matches ||
    /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

  const DEFAULT_SETTINGS = {
    folders: [
      { id: 'f1', name: 'Keep', key: '1' },
      { id: 'f2', name: 'Favorites', key: '2' },
      { id: 'f3', name: 'Archive', key: '3' },
      { id: 'f4', name: 'Delete', key: '4' }
    ],
    overlayStyle: 'grid', // 'grid' | 'pie'
    swipeEnabled: true
  };

  /* =========================================================================
   * Application State
   * ========================================================================= */
  const state = {
    settings: loadSettings(),
    mode: HAS_FSA ? 'fsa' : 'fallback', // 'fsa' (desktop) | 'fallback' (mobile/other)
    sourceDirHandle: null,
    photos: [], // Desktop: { name, handle } | Mobile: { name, file }
    currentIndex: 0,
    currentObjectUrl: null,
    overlayVisible: true,
    isMoving: false,
    lastMove: null, // Single-level undo payload
    capturingFolderId: null,
    toastTimer: null,
    sortedMobileCount: 0
  };

  /* =========================================================================
   * DOM References
   * ========================================================================= */
  const els = {
    progressBadge: document.getElementById('progress-badge'),
    filenameLabel: document.getElementById('filename-label'),
    btnToggleOverlay: document.getElementById('btn-toggle-overlay'),
    btnDownloadZip: document.getElementById('btn-download-zip'),
    zipCount: document.getElementById('zip-count'),
    btnChangeFolder: document.getElementById('btn-change-folder'),
    btnSettings: document.getElementById('btn-settings'),

    welcomeScreen: document.getElementById('welcome-screen'),
    welcomeTitle: document.getElementById('welcome-title'),
    welcomeSubtitle: document.getElementById('welcome-subtitle'),
    btnPickFolder: document.getElementById('btn-pick-folder'),
    btnPickFiles: document.getElementById('btn-pick-files'),
    btnWelcomeZip: document.getElementById('btn-welcome-zip'),
    modeIndicator: document.getElementById('mode-indicator'),
    inputDirectory: document.getElementById('input-directory'),
    inputFiles: document.getElementById('input-files'),

    viewerScreen: document.getElementById('viewer-screen'),
    photoContainer: document.getElementById('photo-container'),
    currentPhoto: document.getElementById('current-photo'),
    photoFallback: document.getElementById('photo-fallback'),
    fallbackFilename: document.getElementById('fallback-filename'),
    swipeHint: document.getElementById('swipe-hint'),
    overlayLayer: document.getElementById('overlay-layer'),

    toast: document.getElementById('toast'),
    toastMessage: document.getElementById('toast-message'),
    btnUndo: document.getElementById('btn-undo'),

    settingsModal: document.getElementById('settings-modal'),
    btnCloseSettings: document.getElementById('btn-close-settings'),
    btnAddFolder: document.getElementById('btn-add-folder'),
    folderList: document.getElementById('folder-list'),
    keyWarning: document.getElementById('key-warning'),
    segButtons: document.querySelectorAll('.seg-btn'),
    swipeSettingsSection: document.getElementById('swipe-settings-section'),
    toggleSwipe: document.getElementById('toggle-swipe'),
    swipeHelp: document.getElementById('swipe-help'),
    btnResetSettings: document.getElementById('btn-reset-settings'),
    btnClearArchive: document.getElementById('btn-clear-archive')
  };

  /* =========================================================================
   * IndexedDB Helper (Mobile / Fallback Storage)
   * ========================================================================= */
  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'id', autoIncrement: true });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbAddFile(folderName, file) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const req = tx.objectStore(IDB_STORE).add({
        folderName,
        fileName: file.name,
        blob: file,
        timestamp: Date.now()
      });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbDeleteFile(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const req = tx.objectStore(IDB_STORE).delete(id);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  async function idbGetAllFiles() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbClearAll() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const req = tx.objectStore(IDB_STORE).clear();
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  async function refreshMobileArchiveCount() {
    if (state.mode !== 'fallback') return;
    const all = await idbGetAllFiles();
    state.sortedMobileCount = all.length;
    els.zipCount.textContent = String(all.length);
    els.btnDownloadZip.classList.toggle('hidden', all.length === 0);
    els.btnWelcomeZip.classList.toggle('hidden', all.length === 0);
    els.btnClearArchive.classList.toggle('hidden', all.length === 0);
  }

  /* =========================================================================
   * Settings Persistence
   * ========================================================================= */
  function loadSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return structuredClone(DEFAULT_SETTINGS);
      const parsed = JSON.parse(raw);
      return {
        folders: Array.isArray(parsed.folders) && parsed.folders.length
          ? parsed.folders
          : structuredClone(DEFAULT_SETTINGS.folders),
        overlayStyle: parsed.overlayStyle === 'pie' ? 'pie' : 'grid',
        swipeEnabled: parsed.swipeEnabled !== false
      };
    } catch {
      return structuredClone(DEFAULT_SETTINGS);
    }
  }

  function saveSettings() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.settings));
  }

  /* =========================================================================
   * Utility Helpers
   * ========================================================================= */
  function isSupportedImage(filename) {
    const idx = filename.lastIndexOf('.');
    if (idx === -1) return false;
    const ext = filename.slice(idx + 1).toLowerCase();
    return SUPPORTED_EXTENSIONS.has(ext);
  }

  function sanitizeFolderName(name) {
    return name.trim().replace(/[<>:"/\\|?*\x00-\x1F]/g, '_') || 'Untitled';
  }

  function normalizeKey(key) {
    if (!key) return '';
    if (key.length === 1) return key.toUpperCase();
    return key;
  }

  function formatKeyDisplay(key) {
    if (!key) return 'Unbound';
    const map = {
      ArrowUp: '↑',
      ArrowDown: '↓',
      ArrowLeft: '←',
      ArrowRight: '→',
      ' ': 'Space'
    };
    return map[key] || key;
  }

  function showToast(message, { undoable = false, duration = 4200 } = {}) {
    clearTimeout(state.toastTimer);
    els.toastMessage.textContent = message;
    els.btnUndo.classList.toggle('hidden', !undoable);
    els.toast.classList.remove('hidden');

    state.toastTimer = setTimeout(() => {
      els.toast.classList.add('hidden');
    }, duration);
  }

  /* =========================================================================
   * Source Folder Selection (Desktop FSA & Mobile Fallback)
   * ========================================================================= */
  async function pickSourceFolder() {
    if (state.mode === 'fsa') {
      try {
        const dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
        await loadFromDirectoryHandle(dirHandle);
      } catch (err) {
        if (err && err.name !== 'AbortError') {
          showToast('Could not open folder. Check browser permissions.');
        }
      }
    } else {
      els.inputDirectory.value = '';
      els.inputDirectory.click();
    }
  }

  async function loadFromDirectoryHandle(dirHandle) {
    state.sourceDirHandle = dirHandle;
    const photos = [];
    let skipped = 0;

    for await (const entry of dirHandle.values()) {
      if (entry.kind === 'file') {
        if (isSupportedImage(entry.name)) {
          photos.push({ name: entry.name, handle: entry });
        } else {
          skipped++;
        }
      }
    }

    photos.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    startSession(photos, skipped);
  }

  function loadFromFileList(fileList) {
    const files = Array.from(fileList || []);
    const photos = [];
    let skipped = 0;

    for (const file of files) {
      if (isSupportedImage(file.name)) {
        photos.push({ name: file.name, file });
      } else {
        skipped++;
      }
    }

    photos.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    startSession(photos, skipped);
  }

  function startSession(photos, skippedCount) {
    state.photos = photos;
    state.currentIndex = 0;
    state.lastMove = null;

    if (photos.length === 0) {
      showWelcomeMessage(
        'No Photos Found',
        skippedCount > 0
          ? `This folder has no supported images (${skippedCount} non-image file${skippedCount === 1 ? '' : 's'} skipped).`
          : 'This folder is empty. Choose another folder containing JPG, PNG, GIF, WebP, or HEIC images.'
      );
      return;
    }

    els.welcomeScreen.classList.add('hidden');
    els.viewerScreen.classList.remove('hidden');
    els.progressBadge.classList.remove('hidden');
    els.filenameLabel.classList.remove('hidden');
    els.btnToggleOverlay.classList.remove('hidden');
    els.btnChangeFolder.classList.remove('hidden');

    renderOverlay();
    renderCurrentPhoto();

    if (skippedCount > 0) {
      showToast(`Loaded ${photos.length} photos (${skippedCount} non-image file${skippedCount === 1 ? '' : 's'} skipped).`);
    }
  }

  function showWelcomeMessage(title, subtitle) {
    revokeCurrentPhotoUrl();
    els.viewerScreen.classList.add('hidden');
    els.welcomeScreen.classList.remove('hidden');
    els.progressBadge.classList.add('hidden');
    els.filenameLabel.classList.add('hidden');
    els.btnToggleOverlay.classList.add('hidden');
    els.welcomeTitle.textContent = title;
    els.welcomeSubtitle.textContent = subtitle;
  }

  /* =========================================================================
   * Photo Rendering
   * ========================================================================= */
  function revokeCurrentPhotoUrl() {
    if (state.currentObjectUrl) {
      URL.revokeObjectURL(state.currentObjectUrl);
      state.currentObjectUrl = null;
    }
  }

  async function renderCurrentPhoto() {
    revokeCurrentPhotoUrl();

    if (state.currentIndex >= state.photos.length) {
      showWelcomeMessage(
        'All Done!',
        state.mode === 'fallback'
          ? 'You sorted every photo in this batch. Download your organized folders as a ZIP below, or pick another folder.'
          : 'You sorted every photo in this folder. Pick another folder to keep going.'
      );
      return;
    }

    const item = state.photos[state.currentIndex];
    els.progressBadge.textContent = `${state.currentIndex + 1} / ${state.photos.length}`;
    els.filenameLabel.textContent = item.name;
    els.currentPhoto.style.transform = '';
    els.currentPhoto.style.opacity = '1';
    els.photoFallback.classList.add('hidden');
    els.currentPhoto.classList.remove('hidden');

    try {
      const file = state.mode === 'fsa' ? await item.handle.getFile() : item.file;
      const url = URL.createObjectURL(file);
      state.currentObjectUrl = url;
      els.currentPhoto.src = url;
    } catch {
      showPhotoFallback(item.name);
    }
  }

  function showPhotoFallback(filename) {
    els.currentPhoto.classList.add('hidden');
    els.fallbackFilename.textContent = filename;
    els.photoFallback.classList.remove('hidden');
  }

  els.currentPhoto.addEventListener('error', () => {
    const item = state.photos[state.currentIndex];
    if (item) showPhotoFallback(item.name);
  });

  /* =========================================================================
   * Overlay Rendering (Grid & Pie/Wedge)
   * ========================================================================= */
  function getFolderHint(folder, index) {
    if (!IS_MOBILE) {
      return folder.key ? formatKeyDisplay(folder.key) : '';
    }
    const swipeActive = state.settings.swipeEnabled && state.settings.folders.length <= 4;
    return swipeActive && SWIPE_DIRECTIONS[index] ? SWIPE_DIRECTIONS[index] : '';
  }

  function renderOverlay() {
    const folders = state.settings.folders;
    els.overlayLayer.innerHTML = '';
    els.overlayLayer.classList.toggle('overlay-hidden', !state.overlayVisible);

    if (!folders.length) return;

    if (state.settings.overlayStyle === 'pie') {
      renderPieOverlay(folders);
    } else {
      renderGridOverlay(folders);
    }
  }

  function renderGridOverlay(folders) {
    const n = folders.length;
    const isPortrait = window.innerHeight > window.innerWidth;
    let cols = Math.ceil(Math.sqrt(n));
    let rows = Math.ceil(n / cols);
    if (isPortrait && cols > rows) [cols, rows] = [rows, cols];

    const grid = document.createElement('div');
    grid.className = 'overlay-grid';
    grid.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
    grid.style.gridTemplateRows = `repeat(${rows}, 1fr)`;

    folders.forEach((folder, index) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'grid-box';
      btn.dataset.folderIndex = String(index);

      const label = document.createElement('span');
      label.className = 'overlay-label';
      label.textContent = folder.name || `Folder ${index + 1}`;
      btn.appendChild(label);

      const hint = getFolderHint(folder, index);
      if (hint) {
        const kbd = document.createElement('span');
        kbd.className = 'overlay-kbd';
        kbd.textContent = hint;
        btn.appendChild(kbd);
      }

      btn.addEventListener('click', () => moveCurrentPhotoToFolder(index));
      grid.appendChild(btn);
    });

    els.overlayLayer.appendChild(grid);
  }

  function renderPieOverlay(folders) {
    const n = folders.length;
    const wrap = document.createElement('div');
    wrap.className = 'overlay-pie-wrap';

    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 400 400');
    svg.setAttribute('class', 'pie-svg');

    const cx = 200;
    const cy = 200;
    const r = 188;

    if (n === 1) {
      const circle = document.createElementNS(svgNS, 'circle');
      circle.setAttribute('cx', String(cx));
      circle.setAttribute('cy', String(cy));
      circle.setAttribute('r', String(r));
      circle.setAttribute('class', 'pie-slice');
      circle.addEventListener('click', () => moveCurrentPhotoToFolder(0));
      svg.appendChild(circle);

      appendPieLabels(svg, svgNS, cx, cy, folders[0], 0);
    } else {
      const step = (2 * Math.PI) / n;
      const startOffset = -Math.PI / 2 - step / 2;

      folders.forEach((folder, i) => {
        const a1 = startOffset + i * step;
        const a2 = a1 + step;
        const x1 = cx + r * Math.cos(a1);
        const y1 = cy + r * Math.sin(a1);
        const x2 = cx + r * Math.cos(a2);
        const y2 = cy + r * Math.sin(a2);
        const largeArc = step > Math.PI ? 1 : 0;

        const path = document.createElementNS(svgNS, 'path');
        path.setAttribute(
          'd',
          `M ${cx} ${cy} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z`
        );
        path.setAttribute('class', 'pie-slice');
        path.addEventListener('click', () => moveCurrentPhotoToFolder(i));
        svg.appendChild(path);

        const mid = a1 + step / 2;
        const labelR = n === 2 ? 95 : 118;
        const lx = cx + labelR * Math.cos(mid);
        const ly = cy + labelR * Math.sin(mid);
        appendPieLabels(svg, svgNS, lx, ly, folder, i);
      });
    }

    wrap.appendChild(svg);
    els.overlayLayer.appendChild(wrap);
  }

  function appendPieLabels(svg, svgNS, x, y, folder, index) {
    const hint = getFolderHint(folder, index);
    const nameText = document.createElementNS(svgNS, 'text');
    nameText.setAttribute('x', x.toFixed(1));
    nameText.setAttribute('y', (hint ? y - 8 : y).toFixed(1));
    nameText.setAttribute('class', 'pie-text');
    const name = folder.name || `Folder ${index + 1}`;
    nameText.textContent = name.length > 16 ? name.slice(0, 15) + '…' : name;
    svg.appendChild(nameText);

    if (hint) {
      const hintText = document.createElementNS(svgNS, 'text');
      hintText.setAttribute('x', x.toFixed(1));
      hintText.setAttribute('y', (y + 11).toFixed(1));
      hintText.setAttribute('class', 'pie-subtext');
      hintText.textContent = hint;
      svg.appendChild(hintText);
    }
  }

  /* =========================================================================
   * Move & Single-Level Undo Logic
   * ========================================================================= */
  async function writeFileToDir(dirHandle, fileName, blob) {
    const newHandle = await dirHandle.getFileHandle(fileName, { create: true });
    const writable = await newHandle.createWritable();
    await writable.write(blob);
    await writable.close();
    return newHandle;
  }

  async function moveCurrentPhotoToFolder(folderIndex) {
    if (state.isMoving) return;
    if (state.currentIndex >= state.photos.length) return;
    const folder = state.settings.folders[folderIndex];
    if (!folder) return;

    const folderName = sanitizeFolderName(folder.name || `Folder ${folderIndex + 1}`);
    const item = state.photos[state.currentIndex];
    state.isMoving = true;

    try {
      if (state.mode === 'fsa') {
        const destDirHandle = await state.sourceDirHandle.getDirectoryHandle(folderName, { create: true });
        const fileData = await item.handle.getFile();
        const destFileHandle = await writeFileToDir(destDirHandle, item.name, fileData);
        await state.sourceDirHandle.removeEntry(item.name);

        state.lastMove = {
          mode: 'fsa',
          index: state.currentIndex,
          fileName: item.name,
          folderName,
          destDirHandle,
          destFileHandle
        };
      } else {
        const recordId = await idbAddFile(folderName, item.file);
        state.lastMove = {
          mode: 'fallback',
          index: state.currentIndex,
          fileName: item.name,
          folderName,
          recordId,
          item
        };
        await refreshMobileArchiveCount();
      }

      state.currentIndex++;
      await renderCurrentPhoto();
      showToast(`Moved to ${folderName}`, { undoable: true });
    } catch (err) {
      console.error(err);
      showToast(`Failed to move ${item.name}. Check folder permissions.`);
    } finally {
      state.isMoving = false;
    }
  }

  async function undoLastMove() {
    if (state.isMoving || !state.lastMove) return;
    const move = state.lastMove;
    state.isMoving = true;

    try {
      if (move.mode === 'fsa') {
        const fileData = await move.destFileHandle.getFile();
        const restoredHandle = await writeFileToDir(state.sourceDirHandle, move.fileName, fileData);
        await move.destDirHandle.removeEntry(move.fileName);
        state.photos[move.index] = { name: move.fileName, handle: restoredHandle };
      } else {
        await idbDeleteFile(move.recordId);
        await refreshMobileArchiveCount();
      }

      state.currentIndex = move.index;
      state.lastMove = null;

      els.welcomeScreen.classList.add('hidden');
      els.viewerScreen.classList.remove('hidden');
      els.progressBadge.classList.remove('hidden');
      els.filenameLabel.classList.remove('hidden');
      els.btnToggleOverlay.classList.remove('hidden');

      await renderCurrentPhoto();
      showToast(`Restored ${move.fileName} to source folder`, { undoable: false, duration: 2500 });
    } catch (err) {
      console.error(err);
      showToast('Could not undo last move.');
    } finally {
      state.isMoving = false;
    }
  }

  /* =========================================================================
   * Keyboard Controls (Desktop)
   * ========================================================================= */
  window.addEventListener('keydown', (e) => {
    // Key capture mode inside Settings
    if (state.capturingFolderId) {
      e.preventDefault();
      e.stopPropagation();

      if (e.key === 'Escape') {
        state.capturingFolderId = null;
        renderSettingsFolders();
        return;
      }

      if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;

      const normalized = normalizeKey(e.key);
      const duplicate = state.settings.folders.find(
        (f) => f.id !== state.capturingFolderId && normalizeKey(f.key) === normalized
      );

      if (duplicate) {
        els.keyWarning.textContent = `Key "${formatKeyDisplay(normalized)}" is already assigned to "${duplicate.name}". Choose another key.`;
        els.keyWarning.classList.remove('hidden');
        state.capturingFolderId = null;
        renderSettingsFolders();
        return;
      }

      const target = state.settings.folders.find((f) => f.id === state.capturingFolderId);
      if (target) {
        target.key = normalized;
        saveSettings();
        renderOverlay();
      }
      els.keyWarning.classList.add('hidden');
      state.capturingFolderId = null;
      renderSettingsFolders();
      return;
    }

    // Ignore shortcuts if modal is open or user is typing in an input
    if (!els.settingsModal.classList.contains('hidden')) return;
    if (['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;

    // Ctrl/Cmd + Z for Undo
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && state.lastMove) {
      e.preventDefault();
      undoLastMove();
      return;
    }

    if (IS_MOBILE) return;
    if (els.viewerScreen.classList.contains('hidden')) return;

    const pressed = normalizeKey(e.key);
    const folderIndex = state.settings.folders.findIndex(
      (f) => f.key && normalizeKey(f.key) === pressed
    );
    if (folderIndex !== -1) {
      e.preventDefault();
      moveCurrentPhotoToFolder(folderIndex);
    }
  });

  /* =========================================================================
   * Touch Swipe Gestures (Mobile)
   * ========================================================================= */
  let touchStartX = 0;
  let touchStartY = 0;
  let isSwiping = false;
  const SWIPE_THRESHOLD = 55;

  function canUseSwipes() {
    return (
      IS_MOBILE &&
      state.settings.swipeEnabled &&
      state.settings.folders.length >= 1 &&
      state.settings.folders.length <= 4
    );
  }

  function getSwipeFolderIndex(dx, dy) {
    if (Math.abs(dy) > Math.abs(dx)) {
      return dy < 0 ? 0 : 1; // Up -> Folder 1, Down -> Folder 2
    }
    return dx < 0 ? 2 : 3; // Left -> Folder 3, Right -> Folder 4
  }

  els.viewerScreen.addEventListener('touchstart', (e) => {
    if (!canUseSwipes() || e.touches.length !== 1) return;
    touchStartX = e.touches[0].clientX;
    touchStartY = e.touches[0].clientY;
    isSwiping = true;
  }, { passive: true });

  els.viewerScreen.addEventListener('touchmove', (e) => {
    if (!isSwiping || !canUseSwipes() || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - touchStartX;
    const dy = e.touches[0].clientY - touchStartY;

    if (Math.hypot(dx, dy) < 18) return;

    els.currentPhoto.style.transform = `translate(${dx * 0.35}px, ${dy * 0.35}px)`;
    const idx = getSwipeFolderIndex(dx, dy);
    const folder = state.settings.folders[idx];
    if (folder) {
      els.swipeHint.textContent = `→ ${folder.name}`;
      els.swipeHint.classList.remove('hidden');
    } else {
      els.swipeHint.classList.add('hidden');
    }
  }, { passive: true });

  els.viewerScreen.addEventListener('touchend', (e) => {
    if (!isSwiping) return;
    isSwiping = false;
    els.swipeHint.classList.add('hidden');

    const touch = e.changedTouches[0];
    const dx = touch.clientX - touchStartX;
    const dy = touch.clientY - touchStartY;

    if (canUseSwipes() && Math.hypot(dx, dy) >= SWIPE_THRESHOLD) {
      const idx = getSwipeFolderIndex(dx, dy);
      if (state.settings.folders[idx]) {
        moveCurrentPhotoToFolder(idx);
        return;
      }
    }
    els.currentPhoto.style.transform = '';
  }, { passive: true });

  /* =========================================================================
   * Zero-Dependency Offline ZIP Builder (STORE method, RFC 1952 / PKZIP)
   * ========================================================================= */
  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  async function buildZipBlob(records) {
    const encoder = new TextEncoder();
    const localParts = [];
    const centralParts = [];
    let offset = 0;
    const usedPaths = new Set();

    for (const rec of records) {
      let path = `${sanitizeFolderName(rec.folderName)}/${rec.fileName}`;
      let suffix = 1;
      while (usedPaths.has(path)) {
        const dot = rec.fileName.lastIndexOf('.');
        const base = dot === -1 ? rec.fileName : rec.fileName.slice(0, dot);
        const ext = dot === -1 ? '' : rec.fileName.slice(dot);
        path = `${sanitizeFolderName(rec.folderName)}/${base}_${suffix++}${ext}`;
      }
      usedPaths.add(path);

      const nameBytes = encoder.encode(path);
      const data = new Uint8Array(await rec.blob.arrayBuffer());
      const crc = crc32(data);

      // Local File Header (30 bytes)
      const localHeader = new ArrayBuffer(30);
      const lv = new DataView(localHeader);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true); // UTF-8
      lv.setUint16(8, 0, true); // STORE
      lv.setUint16(10, 0, true);
      lv.setUint16(12, 0, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);

      localParts.push(new Uint8Array(localHeader), nameBytes, data);

      // Central Directory Header (46 bytes)
      const centralHeader = new ArrayBuffer(46);
      const cv = new DataView(centralHeader);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, 0, true);
      cv.setUint16(14, 0, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);

      centralParts.push(new Uint8Array(centralHeader), nameBytes);
      offset += 30 + nameBytes.length + data.length;
    }

    const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
    const eocd = new ArrayBuffer(22);
    const ev = new DataView(eocd);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, records.length, true);
    ev.setUint16(10, records.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    return new Blob([...localParts, ...centralParts, new Uint8Array(eocd)], {
      type: 'application/zip'
    });
  }

  async function downloadSortedZip() {
    const records = await idbGetAllFiles();
    if (!records.length) {
      showToast('No sorted photos in archive yet.');
      return;
    }
    showToast(`Packaging ${records.length} photo${records.length === 1 ? '' : 's'} into ZIP…`, { duration: 3000 });
    const zipBlob = await buildZipBlob(records);
    const url = URL.createObjectURL(zipBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sorted-photos-${new Date().toISOString().slice(0, 10)}.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  /* =========================================================================
   * Settings Modal UI
   * ========================================================================= */
  function openSettings() {
    els.keyWarning.classList.add('hidden');
    state.capturingFolderId = null;
    renderSettingsUI();
    els.settingsModal.classList.remove('hidden');
  }

  function closeSettings() {
    state.capturingFolderId = null;
    els.settingsModal.classList.add('hidden');
    renderOverlay();
  }

  function renderSettingsUI() {
    renderSettingsFolders();

    els.segButtons.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.style === state.settings.overlayStyle);
    });

    els.swipeSettingsSection.classList.toggle('hidden', !IS_MOBILE);
    els.toggleSwipe.checked = state.settings.swipeEnabled;
    els.swipeHelp.textContent =
      state.settings.folders.length > 4
        ? 'Swipe gestures are automatically paused when more than 4 folders are configured. Tap the overlay instead.'
        : 'Up → Folder 1, Down → Folder 2, Left → Folder 3, Right → Folder 4.';
  }

  function renderSettingsFolders() {
    els.folderList.innerHTML = '';

    state.settings.folders.forEach((folder, idx) => {
      const row = document.createElement('div');
      row.className = 'folder-row';

      const indexSpan = document.createElement('span');
      indexSpan.className = 'folder-index';
      indexSpan.textContent = String(idx + 1);
      row.appendChild(indexSpan);

      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'folder-name-input';
      input.value = folder.name;
      input.placeholder = `Folder ${idx + 1}`;
      input.addEventListener('input', () => {
        folder.name = input.value;
        saveSettings();
      });
      row.appendChild(input);

      if (!IS_MOBILE) {
        const keyBtn = document.createElement('button');
        keyBtn.type = 'button';
        const isCapturing = state.capturingFolderId === folder.id;
        keyBtn.className = `key-capture-btn${isCapturing ? ' capturing' : ''}`;
        keyBtn.textContent = isCapturing ? 'Press key…' : formatKeyDisplay(folder.key);
        keyBtn.title = 'Click and press a key to bind';
        keyBtn.addEventListener('click', () => {
          els.keyWarning.classList.add('hidden');
          state.capturingFolderId = isCapturing ? null : folder.id;
          renderSettingsFolders();
        });
        row.appendChild(keyBtn);
      }

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'remove-folder-btn';
      removeBtn.textContent = '✕';
      removeBtn.title = 'Remove folder';
      removeBtn.disabled = state.settings.folders.length <= 1;
      removeBtn.addEventListener('click', () => {
        if (state.settings.folders.length <= 1) return;
        state.settings.folders.splice(idx, 1);
        saveSettings();
        renderSettingsUI();
        renderOverlay();
      });
      row.appendChild(removeBtn);

      els.folderList.appendChild(row);
    });
  }

  /* =========================================================================
   * Event Listeners & Initialization
   * ========================================================================= */
  els.btnPickFolder.addEventListener('click', pickSourceFolder);
  els.btnChangeFolder.addEventListener('click', pickSourceFolder);
  els.btnPickFiles.addEventListener('click', () => {
    els.inputFiles.value = '';
    els.inputFiles.click();
  });

  els.inputDirectory.addEventListener('change', (e) => loadFromFileList(e.target.files));
  els.inputFiles.addEventListener('change', (e) => loadFromFileList(e.target.files));

  els.btnToggleOverlay.addEventListener('click', () => {
    state.overlayVisible = !state.overlayVisible;
    els.overlayLayer.classList.toggle('overlay-hidden', !state.overlayVisible);
  });

  els.btnUndo.addEventListener('click', undoLastMove);
  els.btnDownloadZip.addEventListener('click', downloadSortedZip);
  els.btnWelcomeZip.addEventListener('click', downloadSortedZip);

  els.btnSettings.addEventListener('click', openSettings);
  els.btnCloseSettings.addEventListener('click', closeSettings);
  els.settingsModal.addEventListener('click', (e) => {
    if (e.target === els.settingsModal) closeSettings();
  });

  els.btnAddFolder.addEventListener('click', () => {
    const nextNum = state.settings.folders.length + 1;
    state.settings.folders.push({
      id: `f_${Date.now()}_${nextNum}`,
      name: `Folder ${nextNum}`,
      key: ''
    });
    saveSettings();
    renderSettingsUI();
    renderOverlay();
  });

  els.segButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.settings.overlayStyle = btn.dataset.style;
      saveSettings();
      renderSettingsUI();
      renderOverlay();
    });
  });

  els.toggleSwipe.addEventListener('change', () => {
    state.settings.swipeEnabled = els.toggleSwipe.checked;
    saveSettings();
    renderOverlay();
  });

  els.btnResetSettings.addEventListener('click', () => {
    state.settings = structuredClone(DEFAULT_SETTINGS);
    saveSettings();
    renderSettingsUI();
    renderOverlay();
    showToast('Settings reset to defaults.');
  });

  els.btnClearArchive.addEventListener('click', async () => {
    await idbClearAll();
    await refreshMobileArchiveCount();
    showToast('Cleared mobile sorted archive.');
  });

  window.addEventListener('resize', () => {
    if (!els.viewerScreen.classList.contains('hidden')) {
      renderOverlay();
    }
  });

  function init() {
    if (state.mode === 'fsa') {
      els.modeIndicator.textContent = 'Desktop Mode: File System Access API enabled (moves files directly on disk).';
    } else {
      els.btnPickFiles.classList.remove('hidden');
      els.modeIndicator.textContent = 'Mobile / Fallback Mode: Sorted photos are stored locally in IndexedDB and exported as a ZIP.';
      refreshMobileArchiveCount();
    }

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch((err) => {
        console.warn('Service Worker registration failed:', err);
      });
    }
  }

  init();
})();