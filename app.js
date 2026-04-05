/**
 * PDFEdit – Browser-based PDF editor
 * Uses PDF.js for rendering/text-extraction and pdf-lib for export.
 *
 * Architecture:
 *   1. pdf-canvas   → rendered PDF page (read-only visual)
 *   2. text-layer   → invisible hit-targets over every text item (edit-text mode)
 *   3. overlay-canvas → white-cover + replacement text + annotations
 *   4. interact-canvas → receives mouse events for draw / shape / add-text tools
 */

// ── PDF.js worker ──────────────────────────────────────────────────────────
pdfjsLib.GlobalWorkerOptions.workerSrc =
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

// ── State ──────────────────────────────────────────────────────────────────
let pdfDoc       = null;   // PDF.js document
let pdfOrigBytes = null;   // original ArrayBuffer (Uint8Array) for pdf-lib export
let currentPage  = 1;
let totalPages   = 0;
let pageScale    = 1.4;    // render scale

let textItems    = [];     // text items extracted from current page
let selectedItem = null;   // currently clicked text item

let mode         = 'edittext';  // edittext | addtext | rect | highlight | draw
let currentColor = '#1a1a18';

// textEdits: { "pageNum_itemIdx": { orig, replacement, x, y, w, h, fontSize, pageNum } }
let textEdits = {};

// annotations per page: array of annotation objects
let annotations = [];

// undo history
let undoStack = [];

// drawing state
let isDrawing  = false;
let drawStart  = { x: 0, y: 0 };
let drawPoints = [];

// canvas refs / contexts
let ovCtx = null;   // overlay canvas context
let ixCtx = null;   // interact canvas context

// palette
const PALETTE = [
  { hex: '#1a1a18', name: 'Black'  },
  { hex: '#534AB7', name: 'Purple' },
  { hex: '#E24B4A', name: 'Red'    },
  { hex: '#1D9E75', name: 'Teal'   },
  { hex: '#EF9F27', name: 'Amber'  },
  { hex: '#378ADD', name: 'Blue'   },
  { hex: '#ffffff', name: 'White'  },
];

// ── Boot ───────────────────────────────────────────────────────────────────
window.addEventListener('DOMContentLoaded', () => {
  buildPalette();
  // keyboard shortcuts
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); undo(); }
    if (e.key === 'Escape') cancelEdit();
    if (e.key === 'Enter' && !e.shiftKey && document.getElementById('edit-form').classList.contains('hidden') === false) {
      e.preventDefault(); applyTextEdit();
    }
  });
});

// ── Palette ────────────────────────────────────────────────────────────────
function buildPalette() {
  const strip = document.getElementById('color-strip');
  PALETTE.forEach(c => {
    const sw = document.createElement('div');
    sw.className = 'color-swatch' + (c.hex === currentColor ? ' active' : '') + (c.hex === '#ffffff' ? ' white-swatch' : '');
    sw.style.background = c.hex;
    sw.title = c.name;
    sw.onclick = () => {
      currentColor = c.hex;
      document.querySelectorAll('.color-swatch').forEach(s => s.classList.remove('active'));
      sw.classList.add('active');
      // update selected annotation color if any
    };
    strip.appendChild(sw);
  });
}

// ── File drop / select ─────────────────────────────────────────────────────
function onDragOver(e)  { e.preventDefault(); document.getElementById('drop-zone').classList.add('dragging'); }
function onDragLeave(e) { document.getElementById('drop-zone').classList.remove('dragging'); }
function onDrop(e) {
  e.preventDefault();
  document.getElementById('drop-zone').classList.remove('dragging');
  const f = e.dataTransfer.files[0];
  if (f && f.type === 'application/pdf') loadPDF(f);
  else alert('Please upload a PDF file.');
}
function onFileSelect(e) {
  const f = e.target.files[0];
  if (f) loadPDF(f);
}

async function loadPDF(file) {
  const buf = await file.arrayBuffer();
  pdfOrigBytes = new Uint8Array(buf);

  pdfDoc = await pdfjsLib.getDocument({ data: buf.slice(0) }).promise;
  totalPages = pdfDoc.numPages;

  // reset state
  textEdits   = {};
  annotations = Array.from({ length: totalPages }, () => []);
  undoStack   = [];

  // show editor
  document.getElementById('upload-view').classList.add('hidden');
  document.getElementById('editor-view').classList.remove('hidden');
  document.getElementById('toolbar').classList.remove('hidden');
  document.getElementById('undo-btn').classList.remove('hidden');
  document.getElementById('export-btn').classList.remove('hidden');
  document.getElementById('export-btn').disabled = false;

  // wire interact canvas events (once)
  const ic = document.getElementById('interact-canvas');
  ic.addEventListener('mousedown', onInteractMouseDown);
  ic.addEventListener('mousemove', onInteractMouseMove);
  ic.addEventListener('mouseup',   onInteractMouseUp);

  await buildThumbs();
  await renderPage(1);
  setMode('edittext');
}

// ── Thumbnails ─────────────────────────────────────────────────────────────
async function buildThumbs() {
  const container = document.getElementById('thumbs');
  container.innerHTML = '';
  for (let i = 1; i <= totalPages; i++) {
    const wrap = document.createElement('div');
    wrap.className = 'page-thumb-wrap';
    wrap.innerHTML = `
      <div class="page-thumb${i === 1 ? ' active' : ''}" id="th-${i}" onclick="goPage(${i})">
        <canvas id="tc-${i}"></canvas>
      </div>
      <div class="page-num">${i}</div>`;
    container.appendChild(wrap);

    const pg = await pdfDoc.getPage(i);
    const vp = pg.getViewport({ scale: 0.22 });
    const tc = document.getElementById('tc-' + i);
    tc.width  = vp.width;
    tc.height = vp.height;
    await pg.render({ canvasContext: tc.getContext('2d'), viewport: vp }).promise;
  }
}

async function goPage(n) {
  currentPage = n;
  document.querySelectorAll('.page-thumb').forEach(t => t.classList.remove('active'));
  const th = document.getElementById('th-' + n);
  if (th) th.classList.add('active');
  selectedItem = null;
  cancelEdit();
  await renderPage(n);
}

// ── Render page ────────────────────────────────────────────────────────────
async function renderPage(n) {
  document.getElementById('page-info').textContent = `Page ${n} / ${totalPages}`;

  const page = await pdfDoc.getPage(n);
  const vp   = page.getViewport({ scale: pageScale });

  // PDF canvas
  const canvas = document.getElementById('pdf-canvas');
  canvas.width  = vp.width;
  canvas.height = vp.height;
  await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;

  // overlay + interact canvases
  const oc = document.getElementById('overlay-canvas');
  const ic = document.getElementById('interact-canvas');
  oc.width = ic.width  = vp.width;
  oc.height = ic.height = vp.height;
  ovCtx = oc.getContext('2d');
  ixCtx = ic.getContext('2d');

  // extract text
  const tc = await page.getTextContent();
  textItems = [];
  tc.items.forEach((item, idx) => {
    if (!item.str.trim()) return;
    const tx     = pdfjsLib.Util.transform(vp.transform, item.transform);
    const x      = tx[4];
    const y      = tx[5];
    const fontSize = Math.sqrt(tx[0] * tx[0] + tx[1] * tx[1]);
    const width  = item.width * pageScale;
    textItems.push({ idx, str: item.str, x, y, w: width, h: fontSize, fontSize, tx, item, pageNum: n });
  });

  buildTextLayer(vp);
  redrawOverlay();
  applyCursor();
}

// ── Text layer (clickable hit targets) ─────────────────────────────────────
function buildTextLayer(vp) {
  const layer = document.getElementById('text-layer');
  layer.style.width  = vp.width  + 'px';
  layer.style.height = vp.height + 'px';
  layer.innerHTML = '';

  if (mode !== 'edittext') return;

  textItems.forEach((ti, localIdx) => {
    const div = document.createElement('div');
    div.className = 'text-item';
    div.style.left     = ti.x + 'px';
    div.style.bottom   = (vp.height - ti.y) + 'px';
    div.style.fontSize = ti.fontSize + 'px';
    div.style.width    = Math.max(ti.w, 20) + 'px';
    div.style.height   = (ti.h * 1.3) + 'px';
    div.style.pointerEvents = 'all';
    div.title = ti.str;

    const key = `${currentPage}_${ti.idx}`;
    if (textEdits[key]) div.classList.add('edited');

    div.onclick = (e) => { e.stopPropagation(); selectTextItem(localIdx); };
    layer.appendChild(div);
  });
}

// ── Overlay drawing ────────────────────────────────────────────────────────
function redrawOverlay() {
  if (!ovCtx) return;
  const canvas = document.getElementById('pdf-canvas');
  ovCtx.clearRect(0, 0, canvas.width, canvas.height);

  // white-cover + replacement text for each edit on this page
  Object.entries(textEdits).forEach(([key, edit]) => {
    if (edit.pageNum !== currentPage) return;
    const pad = 3;
    // cover original
    ovCtx.fillStyle = '#ffffff';
    ovCtx.fillRect(
      edit.x - pad,
      edit.y - edit.h - pad,
      edit.w + pad * 2 + 16,
      edit.h + pad * 2 + 4
    );
    // draw new text
    ovCtx.fillStyle = '#1a1a18';
    ovCtx.font = `${edit.fontSize * 0.92}px serif`;
    ovCtx.fillText(edit.replacement, edit.x, edit.y);
  });

  // annotations
  (annotations[currentPage - 1] || []).forEach(a => drawAnnotation(a));

  // selection highlight
  if (selectedItem && mode === 'edittext') {
    const ti = textItems[selectedItem.localIdx];
    if (ti) {
      ovCtx.strokeStyle = '#534AB7';
      ovCtx.lineWidth   = 1.5;
      ovCtx.setLineDash([3, 3]);
      ovCtx.strokeRect(ti.x - 2, ti.y - ti.h - 2, ti.w + 4, ti.h + 4);
      ovCtx.setLineDash([]);
    }
  }
}

function drawAnnotation(a) {
  ovCtx.save();
  switch (a.type) {
    case 'rect': {
      const col = a.color || '#534AB7';
      ovCtx.strokeStyle = col;
      ovCtx.lineWidth   = a.stroke || 2;
      ovCtx.strokeRect(a.x, a.y, a.w, a.h);
      break;
    }
    case 'highlight': {
      ovCtx.fillStyle = hexToRgba(a.color || '#EF9F27', 0.38);
      ovCtx.fillRect(a.x, a.y, a.w, a.h);
      break;
    }
    case 'draw': {
      if (a.pts && a.pts.length > 1) {
        ovCtx.beginPath();
        ovCtx.moveTo(a.pts[0].x, a.pts[0].y);
        a.pts.slice(1).forEach(p => ovCtx.lineTo(p.x, p.y));
        ovCtx.strokeStyle = a.color || '#534AB7';
        ovCtx.lineWidth   = a.stroke || 2;
        ovCtx.lineCap = ovCtx.lineJoin = 'round';
        ovCtx.stroke();
      }
      break;
    }
    case 'addtext': {
      ovCtx.fillStyle = a.color || '#1a1a18';
      ovCtx.font = `${a.fontSize || 14}px serif`;
      ovCtx.fillText(a.text || '', a.x, a.y);
      break;
    }
  }
  ovCtx.restore();
}

// ── Select text item ───────────────────────────────────────────────────────
function selectTextItem(localIdx) {
  if (mode !== 'edittext') return;
  const ti  = textItems[localIdx];
  const key = `${currentPage}_${ti.idx}`;
  selectedItem = { localIdx, ti };

  document.getElementById('rp-hint').style.display = 'none';
  document.getElementById('edit-form').classList.remove('hidden');
  document.getElementById('orig-text-label').innerHTML =
    `<strong>Original:</strong> ${escapeHtml(ti.str)}`;

  const existing = textEdits[key];
  const ta = document.getElementById('edit-textarea');
  ta.value = existing ? existing.replacement : ti.str;
  ta.focus();
  ta.select();

  redrawOverlay();
}

function applyTextEdit() {
  if (!selectedItem) return;
  const ti      = selectedItem.ti;
  const newText = document.getElementById('edit-textarea').value.trim();
  if (!newText) return;

  const key = `${currentPage}_${ti.idx}`;
  saveUndo();
  textEdits[key] = {
    replacement: newText,
    orig:   ti.str,
    x:      ti.x,
    y:      ti.y,
    w:      ti.w,
    h:      ti.h,
    fontSize: ti.fontSize,
    pageNum:  currentPage,
  };

  const vp = { width: document.getElementById('pdf-canvas').width,
               height: document.getElementById('pdf-canvas').height };
  buildTextLayer(vp);
  redrawOverlay();
  updateEditList();
  cancelEdit();
}

function cancelEdit() {
  selectedItem = null;
  document.getElementById('rp-hint').style.display = '';
  document.getElementById('edit-form').classList.add('hidden');
  document.getElementById('edit-textarea').value = '';
  redrawOverlay();
}

// ── Edit list (right panel) ────────────────────────────────────────────────
function updateEditList() {
  const list    = document.getElementById('edit-list');
  const entries = Object.entries(textEdits);
  document.getElementById('edit-count').textContent = entries.length;

  if (!entries.length) {
    list.innerHTML = '<p class="list-empty">No text edits yet.</p>';
    return;
  }
  list.innerHTML = '';
  entries.forEach(([key, edit]) => {
    const item = document.createElement('div');
    item.className = 'edit-item';
    item.innerHTML = `
      <div class="orig">${escapeHtml(edit.orig.slice(0, 45))}${edit.orig.length > 45 ? '…' : ''}</div>
      <div class="repl">${escapeHtml(edit.replacement.slice(0, 45))}${edit.replacement.length > 45 ? '…' : ''}</div>
      <div class="page-tag">Page ${edit.pageNum}</div>
      <button class="item-del" onclick="removeEdit('${key}', event)" title="Remove edit">×</button>`;
    list.appendChild(item);
  });
}

function removeEdit(key, e) {
  e.stopPropagation();
  saveUndo();
  delete textEdits[key];
  const vp = { width: document.getElementById('pdf-canvas').width,
               height: document.getElementById('pdf-canvas').height };
  buildTextLayer(vp);
  redrawOverlay();
  updateEditList();
}

// ── Annotations list ───────────────────────────────────────────────────────
function updateAnnList() {
  const list  = document.getElementById('ann-list');
  const total = annotations.reduce((s, a) => s + a.length, 0);
  document.getElementById('ann-count').textContent = total;

  if (!total) { list.innerHTML = '<p class="list-empty">No annotations yet.</p>'; return; }
  list.innerHTML = '';
  annotations.forEach((pageAnns, pi) => {
    pageAnns.forEach((a, ai) => {
      const item = document.createElement('div');
      item.className = 'ann-item';
      const label = a.type === 'addtext'
        ? `"${(a.text || '').slice(0, 20)}" (p.${pi + 1})`
        : `${a.type} (p.${pi + 1})`;
      item.innerHTML = `<span class="ann-item-label">${label}</span>
        <button class="item-del" onclick="removeAnn(${pi},${ai},event)">×</button>`;
      list.appendChild(item);
    });
  });
}

function removeAnn(pi, ai, e) {
  e.stopPropagation();
  saveUndo();
  annotations[pi].splice(ai, 1);
  redrawOverlay();
  updateAnnList();
}

// ── Mode / toolbar ─────────────────────────────────────────────────────────
function setMode(m) {
  mode = m;
  ['edittext', 'addtext', 'rect', 'highlight', 'draw'].forEach(t => {
    const btn = document.getElementById('tool-' + t);
    if (btn) btn.classList.toggle('active', t === m);
  });

  const ic  = document.getElementById('interact-canvas');
  const tl  = document.getElementById('text-layer');
  const vp  = { width: document.getElementById('pdf-canvas').width,
                height: document.getElementById('pdf-canvas').height };

  const hints = {
    edittext:  'Click on any text in the PDF to select and edit it.',
    addtext:   'Click anywhere on the PDF to add new text.',
    rect:      'Click and drag to draw a rectangle.',
    highlight: 'Click and drag to add a highlight.',
    draw:      'Click and drag to draw freehand.',
  };
  document.getElementById('rp-hint').textContent = hints[m] || '';
  document.getElementById('rp-hint').style.display = '';

  if (m === 'edittext') {
    ic.style.pointerEvents = 'none';
    tl.style.pointerEvents = 'all';
    ic.style.cursor = 'default';
    buildTextLayer(vp);
  } else {
    ic.style.pointerEvents = 'all';
    tl.style.pointerEvents = 'none';
    tl.innerHTML = '';
    ic.style.cursor = (m === 'addtext') ? 'text' : 'crosshair';
  }
  cancelEdit();
  applyCursor();
}

function applyCursor() {
  const ic = document.getElementById('interact-canvas');
  if (mode === 'edittext') ic.style.cursor = 'default';
  else if (mode === 'addtext') ic.style.cursor = 'text';
  else ic.style.cursor = 'crosshair';
}

// ── Interact canvas events ─────────────────────────────────────────────────
function onInteractMouseDown(e) {
  const pos = getCanvasPos(e);

  if (mode === 'addtext') {
    const text = prompt('Enter text to add:', '');
    if (text && text.trim()) {
      saveUndo();
      annotations[currentPage - 1].push({
        type: 'addtext', x: pos.x, y: pos.y,
        text: text.trim(), fontSize: 14, color: currentColor,
      });
      redrawOverlay();
      updateAnnList();
    }
    return;
  }

  if (['rect', 'highlight', 'draw'].includes(mode)) {
    isDrawing  = true;
    drawStart  = pos;
    drawPoints = [pos];
  }
}

function onInteractMouseMove(e) {
  if (!isDrawing) return;
  const pos = getCanvasPos(e);
  redrawOverlay();
  ovCtx.save();

  if (mode === 'rect') {
    ovCtx.strokeStyle = currentColor;
    ovCtx.lineWidth   = 2;
    ovCtx.setLineDash([5, 4]);
    ovCtx.strokeRect(drawStart.x, drawStart.y, pos.x - drawStart.x, pos.y - drawStart.y);
    ovCtx.setLineDash([]);
  } else if (mode === 'highlight') {
    const hColor = currentColor === '#1a1a18' ? '#EF9F27' : currentColor;
    ovCtx.fillStyle = hexToRgba(hColor, 0.38);
    ovCtx.fillRect(drawStart.x, drawStart.y, pos.x - drawStart.x, pos.y - drawStart.y);
  } else if (mode === 'draw') {
    drawPoints.push(pos);
    if (drawPoints.length > 1) {
      ovCtx.beginPath();
      ovCtx.moveTo(drawPoints[0].x, drawPoints[0].y);
      drawPoints.slice(1).forEach(p => ovCtx.lineTo(p.x, p.y));
      ovCtx.strokeStyle  = currentColor;
      ovCtx.lineWidth    = 2;
      ovCtx.lineCap = ovCtx.lineJoin = 'round';
      ovCtx.stroke();
    }
  }
  ovCtx.restore();
}

function onInteractMouseUp(e) {
  if (!isDrawing) return;
  isDrawing = false;
  const pos = getCanvasPos(e);
  saveUndo();

  if (mode === 'rect') {
    annotations[currentPage - 1].push({
      type: 'rect',
      x: drawStart.x, y: drawStart.y,
      w: pos.x - drawStart.x, h: pos.y - drawStart.y,
      color: currentColor, stroke: 2,
    });
  } else if (mode === 'highlight') {
    const hColor = currentColor === '#1a1a18' ? '#EF9F27' : currentColor;
    annotations[currentPage - 1].push({
      type: 'highlight',
      x: drawStart.x, y: drawStart.y,
      w: pos.x - drawStart.x, h: pos.y - drawStart.y,
      color: hColor,
    });
  } else if (mode === 'draw' && drawPoints.length > 1) {
    annotations[currentPage - 1].push({
      type: 'draw', pts: drawPoints.slice(),
      color: currentColor, stroke: 2,
    });
  }

  redrawOverlay();
  updateAnnList();
}

function getCanvasPos(e) {
  const r = document.getElementById('interact-canvas').getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

// ── Undo ────────────────────────────────────────────────────────────────────
function saveUndo() {
  undoStack.push({
    edits: JSON.parse(JSON.stringify(textEdits)),
    anns:  JSON.parse(JSON.stringify(annotations)),
  });
}

function undo() {
  if (!undoStack.length) return;
  const snap = undoStack.pop();
  textEdits   = snap.edits;
  annotations = snap.anns;
  selectedItem = null;

  const vp = { width: document.getElementById('pdf-canvas').width,
               height: document.getElementById('pdf-canvas').height };
  buildTextLayer(vp);
  redrawOverlay();
  updateEditList();
  updateAnnList();
}

// ── Export PDF ──────────────────────────────────────────────────────────────
async function exportPDF() {
  const btn = document.getElementById('export-btn');
  btn.textContent = 'Exporting…';
  btn.disabled = true;

  try {
    const { PDFDocument, rgb, StandardFonts } = PDFLib;
    const doc  = await PDFDocument.load(pdfOrigBytes);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const pages = doc.getPages();

    for (let pi = 0; pi < totalPages; pi++) {
      const page   = pages[pi];
      const pw     = page.getWidth();
      const ph     = page.getHeight();
      const pdfPg  = await pdfDoc.getPage(pi + 1);
      const vp     = pdfPg.getViewport({ scale: pageScale });
      const sx     = pw / vp.width;
      const sy     = ph / vp.height;

      // ── text replacements ──
      Object.entries(textEdits).forEach(([, edit]) => {
        if (edit.pageNum !== pi + 1) return;
        const pad = 3;
        // white cover
        page.drawRectangle({
          x: edit.x * sx - pad,
          y: ph - edit.y * sy - pad,
          width:  (edit.w + 16) * sx + pad * 2,
          height: (edit.h + 4) * sy + pad * 2,
          color: rgb(1, 1, 1),
          borderWidth: 0,
        });
        // replacement text
        const fs = Math.max(edit.fontSize * sx * 0.88, 5);
        page.drawText(edit.replacement, {
          x:    edit.x * sx,
          y:    ph - edit.y * sy + 2,
          size: fs,
          font,
          color: rgb(0, 0, 0),
        });
      });

      // ── annotations ──
      (annotations[pi] || []).forEach(a => {
        if (a.type === 'rect') {
          const col = hexToRgbFloat(a.color || '#534AB7');
          page.drawRectangle({
            x:           Math.min(a.x, a.x + a.w) * sx,
            y:           ph - Math.max(a.y, a.y + a.h) * sy,
            width:       Math.abs(a.w) * sx,
            height:      Math.abs(a.h) * sy,
            borderColor: rgb(...col),
            borderWidth: (a.stroke || 2) * sx,
            color:       rgb(1, 1, 1),
            opacity:     0,
          });
        } else if (a.type === 'highlight') {
          const col = hexToRgbFloat(a.color || '#EF9F27');
          page.drawRectangle({
            x:      Math.min(a.x, a.x + a.w) * sx,
            y:      ph - Math.max(a.y, a.y + a.h) * sy,
            width:  Math.abs(a.w) * sx,
            height: Math.abs(a.h) * sy,
            color:  rgb(...col),
            opacity: 0.38,
            borderWidth: 0,
          });
        } else if (a.type === 'draw' && a.pts && a.pts.length > 1) {
          const col = hexToRgbFloat(a.color || '#534AB7');
          for (let k = 0; k < a.pts.length - 1; k++) {
            const p1 = a.pts[k], p2 = a.pts[k + 1];
            page.drawLine({
              start: { x: p1.x * sx, y: ph - p1.y * sy },
              end:   { x: p2.x * sx, y: ph - p2.y * sy },
              thickness: (a.stroke || 2) * sx,
              color: rgb(...col),
            });
          }
        } else if (a.type === 'addtext') {
          const col = hexToRgbFloat(a.color || '#1a1a18');
          const fs  = Math.max((a.fontSize || 14) * sx * 0.88, 5);
          page.drawText(a.text || '', {
            x:    a.x * sx,
            y:    ph - a.y * sy,
            size: fs,
            font,
            color: rgb(...col),
          });
        }
      });
    }

    const bytes = await doc.save();
    const blob  = new Blob([bytes], { type: 'application/pdf' });
    const url   = URL.createObjectURL(blob);
    const a     = document.createElement('a');
    a.href     = url;
    a.download = 'edited.pdf';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  } catch (err) {
    console.error(err);
    alert('Export failed: ' + err.message);
  }

  btn.textContent = 'Export PDF';
  btn.disabled    = false;
}

// ── Helpers ─────────────────────────────────────────────────────────────────
function hexToRgba(hex, alpha) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

function hexToRgbFloat(hex) {
  if (!hex || hex === '#ffffff') return [1, 1, 1];
  return [
    parseInt(hex.slice(1, 3), 16) / 255,
    parseInt(hex.slice(3, 5), 16) / 255,
    parseInt(hex.slice(5, 7), 16) / 255,
  ];
}

function escapeHtml(str) {
  return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
