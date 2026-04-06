/**
 * argPdfEditor — app.js
 *
 * Features:
 *  - Edit existing PDF text (white-cover + replacement) with font/size/bold/italic/colour
 *  - Add draggable, resizable text boxes with move handle
 *  - Desktop / Mobile view toggle
 *  - Rectangle shapes, highlights, freehand draw
 *  - Per-page annotations & text-edits
 *  - Undo stack (Ctrl+Z)
 *  - Export to PDF via pdf-lib
 *  - New File button always visible
 */

// ── PDF.js worker ──────────────────────────────────────────────────────────
pdfjsLib.GlobalWorkerOptions.workerSrc =
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

// ── State ──────────────────────────────────────────────────────────────────
let pdfDoc       = null;
let pdfOrigBytes = null;
let currentPage  = 1;
let totalPages   = 0;
let pageScale    = 1.4;
let viewMode     = 'desktop';  // 'desktop' | 'mobile'

// Text items on current rendered page
let textItems = [];
let selectedItem = null;

// Current tool mode
let mode = 'edittext';

// Currently selected color for annotation tools
let currentColor = '#1a1a18';

// Text edit properties (for the edit-text panel)
let editProps = { font: 'Helvetica', size: 14, bold: false, italic: false, color: '#000000' };

// textEdits: { "pg_idx": { orig, replacement, x, y, w, h, fontSize, font, bold, italic, color, pageNum } }
let textEdits = {};

// annotations[pageIndex] = array of annotation objects
let annotations = [];

// draggable text boxes[pageIndex] = array of textbox objects
let textBoxes = [];

// Undo stack: snapshots of { textEdits, annotations, textBoxes }
let undoStack = [];

// Drawing state
let isDrawing  = false;
let drawStart  = { x: 0, y: 0 };
let drawPoints = [];

// Canvas context refs
let ovCtx = null;
let ixCtx = null;

// Current viewport dimensions
let vpW = 0, vpH = 0;

// ── Color palette ──────────────────────────────────────────────────────────
const COLORS = [
  { hex: '#18181A', label: 'Black'   },
  { hex: '#2D6BE4', label: 'Blue'    },
  { hex: '#DC2626', label: 'Red'     },
  { hex: '#16A34A', label: 'Green'   },
  { hex: '#D97706', label: 'Amber'   },
  { hex: '#7C3AED', label: 'Violet'  },
  { hex: '#0891B2', label: 'Cyan'    },
  { hex: '#FFFFFF', label: 'White'   },
];

// ── DOMContentLoaded ───────────────────────────────────────────────────────
window.addEventListener('DOMContentLoaded', () => {
  buildColorStrip();
  buildQuickSwatch();

  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); undo(); }
    if (e.key === 'Escape') cancelEdit();
    if (e.key === 'e') setMode('edittext');
    if (e.key === 't') setMode('addtext');
    if (e.key === 'h') setMode('highlight');
    if (e.key === 'r') setMode('rect');
    if (e.key === 'd') setMode('draw');
  });
});

// ── Palette ────────────────────────────────────────────────────────────────
function buildColorStrip() {
  const strip = document.getElementById('color-strip');
  COLORS.forEach(c => {
    const sw = document.createElement('div');
    sw.className = 'cswatch' + (c.hex === currentColor ? ' active' : '') + (c.hex === '#FFFFFF' ? ' cs-white' : '');
    sw.style.background = c.hex;
    sw.title = c.label;
    sw.onclick = () => {
      currentColor = c.hex;
      document.querySelectorAll('.cswatch').forEach(s => s.classList.remove('active'));
      sw.classList.add('active');
    };
    strip.appendChild(sw);
  });
}

function buildQuickSwatch() {
  const qs = document.getElementById('quick-swatch');
  if (!qs) return;
  const quickColors = ['#000000','#DC2626','#2D6BE4','#16A34A','#D97706'];
  quickColors.forEach(hex => {
    const sw = document.createElement('div');
    sw.className = 'qswatch' + (hex === '#FFFFFF' ? ' qs-white' : '');
    sw.style.background = hex;
    sw.title = hex;
    sw.onclick = () => {
      document.getElementById('fp-color').value = hex;
      editProps.color = hex;
    };
    qs.appendChild(sw);
  });
}

// ── File handling ──────────────────────────────────────────────────────────
function onDragOver(e)  { e.preventDefault(); document.getElementById('drop-zone').classList.add('dragging'); }
function onDragLeave(e) { document.getElementById('drop-zone').classList.remove('dragging'); }
function onDrop(e) {
  e.preventDefault();
  document.getElementById('drop-zone').classList.remove('dragging');
  const f = e.dataTransfer.files[0];
  if (f && f.type === 'application/pdf') loadPDF(f);
  else alert('Please drop a PDF file.');
}
function onFileSelect(e) {
  const f = e.target.files[0];
  if (f) loadPDF(f);
}

function newFile() {
  // Reset state and go back to upload screen
  if (pdfDoc && !confirm('Open a new file? Unsaved edits will be lost.')) return;
  pdfDoc       = null;
  pdfOrigBytes = null;
  textEdits    = {};
  annotations  = [];
  textBoxes    = [];
  undoStack    = [];
  textItems    = [];
  selectedItem = null;

  document.getElementById('upload-view').classList.remove('hidden');
  document.getElementById('editor-view').classList.add('hidden');
  document.getElementById('nav-toolbar').style.display = 'none';
  document.getElementById('undo-btn').classList.add('hidden');
  document.getElementById('export-btn').classList.add('hidden');

  // reset file input so same file can be re-selected
  const fi = document.getElementById('file-input');
  fi.value = '';
}

async function loadPDF(file) {
  const buf = await file.arrayBuffer();
  pdfOrigBytes = new Uint8Array(buf);
  pdfDoc = await pdfjsLib.getDocument({ data: buf.slice(0) }).promise;
  totalPages  = pdfDoc.numPages;
  currentPage = 1;

  textEdits   = {};
  annotations = Array.from({ length: totalPages }, () => []);
  textBoxes   = Array.from({ length: totalPages }, () => []);
  undoStack   = [];

  document.getElementById('upload-view').classList.add('hidden');
  document.getElementById('editor-view').classList.remove('hidden');
  document.getElementById('nav-toolbar').style.display = 'flex';
  document.getElementById('undo-btn').classList.remove('hidden');
  document.getElementById('export-btn').classList.remove('hidden');
  document.getElementById('export-btn').disabled = false;

  // Wire interact canvas events once
  const ic = document.getElementById('interact-canvas');
  ic.addEventListener('mousedown', onInteractDown);
  ic.addEventListener('mousemove', onInteractMove);
  ic.addEventListener('mouseup',   onInteractUp);

  document.getElementById('sidebar-total').textContent = totalPages + (totalPages === 1 ? ' page' : ' pages');

  await buildThumbs();
  await renderPage(1);
  setMode('edittext');
}

// ── Thumbnails ─────────────────────────────────────────────────────────────
async function buildThumbs() {
  const c = document.getElementById('thumbs');
  c.innerHTML = '';
  for (let i = 1; i <= totalPages; i++) {
    const wrap = document.createElement('div');
    wrap.className = 'thumb-wrap';
    wrap.innerHTML = `
      <div class="thumb-box${i === 1 ? ' active' : ''}" id="th-${i}" onclick="goPage(${i})">
        <canvas id="tc-${i}"></canvas>
      </div>
      <div class="thumb-num">${i}</div>`;
    c.appendChild(wrap);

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
  document.querySelectorAll('.thumb-box').forEach(t => t.classList.remove('active'));
  const th = document.getElementById('th-' + n);
  if (th) th.classList.add('active');
  cancelEdit();
  await renderPage(n);
}

// ── Render page ────────────────────────────────────────────────────────────
async function renderPage(n) {
  document.getElementById('page-chip').textContent = `${n} / ${totalPages}`;

  const scale = viewMode === 'mobile' ? 0.6 : pageScale;
  const page  = await pdfDoc.getPage(n);
  const vp    = page.getViewport({ scale });

  vpW = vp.width;
  vpH = vp.height;

  const canvas = document.getElementById('pdf-canvas');
  canvas.width  = vpW;
  canvas.height = vpH;
  await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;

  ['overlay-canvas', 'interact-canvas'].forEach(id => {
    const c = document.getElementById(id);
    c.width  = vpW;
    c.height = vpH;
  });
  ovCtx = document.getElementById('overlay-canvas').getContext('2d');
  ixCtx = document.getElementById('interact-canvas').getContext('2d');

  // Extract text positions
  const tc = await page.getTextContent();
  textItems = [];
  tc.items.forEach((item, idx) => {
    if (!item.str.trim()) return;
    const tx       = pdfjsLib.Util.transform(vp.transform, item.transform);
    const x        = tx[4];
    const y        = tx[5];
    const fontSize = Math.sqrt(tx[0] * tx[0] + tx[1] * tx[1]);
    const width    = item.width * scale;
    textItems.push({ idx, str: item.str, x, y, w: width, h: fontSize, fontSize, pageNum: n });
  });

  buildTextLayer();
  rebuildTextboxes();
  redrawOverlay();
  syncInteractCursor();
}

// ── Text hit layer ─────────────────────────────────────────────────────────
function buildTextLayer() {
  const layer = document.getElementById('text-layer');
  layer.style.width  = vpW + 'px';
  layer.style.height = vpH + 'px';
  layer.innerHTML = '';
  if (mode !== 'edittext') return;

  textItems.forEach((ti, localIdx) => {
    const div = document.createElement('div');
    div.className = 'text-item';
    div.style.left     = ti.x + 'px';
    div.style.bottom   = (vpH - ti.y) + 'px';
    div.style.fontSize = ti.fontSize + 'px';
    div.style.width    = Math.max(ti.w, 20) + 'px';
    div.style.height   = (ti.h * 1.35) + 'px';
    div.style.pointerEvents = 'all';
    div.title = ti.str;
    const key = `${currentPage}_${ti.idx}`;
    if (textEdits[key]) div.classList.add('edited');
    div.onclick = e => { e.stopPropagation(); selectTextItem(localIdx); };
    layer.appendChild(div);
  });
}

// ── Overlay drawing ────────────────────────────────────────────────────────
function redrawOverlay() {
  if (!ovCtx) return;
  ovCtx.clearRect(0, 0, vpW, vpH);

  // White covers + replacement text
  Object.entries(textEdits).forEach(([key, ed]) => {
    if (ed.pageNum !== currentPage) return;
    const pad = 3;
    ovCtx.fillStyle = '#ffffff';
    ovCtx.fillRect(ed.x - pad, ed.y - ed.h - pad, ed.w + 20 + pad * 2, ed.h + pad * 2 + 4);

    let fontStr = '';
    if (ed.italic) fontStr += 'italic ';
    if (ed.bold)   fontStr += 'bold ';
    fontStr += `${ed.fontSize * 0.92}px `;
    fontStr += ed.font || 'serif';
    ovCtx.font      = fontStr;
    ovCtx.fillStyle = ed.color || '#000000';
    ovCtx.fillText(ed.replacement, ed.x, ed.y);
  });

  // Annotations
  (annotations[currentPage - 1] || []).forEach(a => drawAnn(a));

  // Selection box
  if (selectedItem && mode === 'edittext') {
    const ti = textItems[selectedItem.localIdx];
    if (ti) {
      ovCtx.strokeStyle = '#2D6BE4';
      ovCtx.lineWidth   = 1.5;
      ovCtx.setLineDash([3, 3]);
      ovCtx.strokeRect(ti.x - 2, ti.y - ti.h - 2, ti.w + 4, ti.h + 4);
      ovCtx.setLineDash([]);
    }
  }
}

function drawAnn(a) {
  ovCtx.save();
  if (a.type === 'rect') {
    ovCtx.strokeStyle = a.color || '#2D6BE4';
    ovCtx.lineWidth   = a.stroke || 2;
    ovCtx.strokeRect(a.x, a.y, a.w, a.h);
  } else if (a.type === 'highlight') {
    ovCtx.fillStyle = hexAlpha(a.color || '#D97706', 0.38);
    ovCtx.fillRect(a.x, a.y, a.w, a.h);
  } else if (a.type === 'draw' && a.pts && a.pts.length > 1) {
    ovCtx.beginPath();
    ovCtx.moveTo(a.pts[0].x, a.pts[0].y);
    a.pts.slice(1).forEach(p => ovCtx.lineTo(p.x, p.y));
    ovCtx.strokeStyle  = a.color || '#18181A';
    ovCtx.lineWidth    = a.stroke || 2;
    ovCtx.lineCap = ovCtx.lineJoin = 'round';
    ovCtx.stroke();
  }
  ovCtx.restore();
}

// ── Text box layer (draggable boxes) ───────────────────────────────────────
function rebuildTextboxes() {
  const layer = document.getElementById('textbox-layer');
  layer.innerHTML = '';
  layer.style.width  = vpW + 'px';
  layer.style.height = vpH + 'px';
  layer.style.pointerEvents = 'none';

  (textBoxes[currentPage - 1] || []).forEach((tb, idx) => {
    createTextboxDOM(tb, idx);
  });
}

function createTextboxDOM(tb, idx) {
  const layer = document.getElementById('textbox-layer');
  const box   = document.createElement('div');
  box.className  = 'draggable-textbox';
  box.dataset.idx = idx;
  box.style.left   = tb.x + 'px';
  box.style.top    = tb.y + 'px';
  box.style.width  = (tb.w || 160) + 'px';
  box.style.minHeight = (tb.h || 40) + 'px';
  box.style.pointerEvents = 'all';

  // Drag handle
  const handle = document.createElement('div');
  handle.className = 'dtb-handle';
  handle.innerHTML = '<span class="dtb-handle-dots">⠿ ⠿ ⠿</span>';

  const delBtn = document.createElement('button');
  delBtn.className = 'dtb-delete';
  delBtn.textContent = '×';
  delBtn.title = 'Delete';
  delBtn.onclick = e => { e.stopPropagation(); deleteTextbox(idx); };
  handle.appendChild(delBtn);

  // Editable content
  const content = document.createElement('div');
  content.className      = 'dtb-content';
  content.contentEditable = 'true';
  content.innerText       = tb.text || 'Text';
  content.style.fontFamily = tb.font || 'DM Sans, sans-serif';
  content.style.fontSize   = (tb.fontSize || 14) + 'px';
  content.style.fontWeight  = tb.bold   ? '700' : '400';
  content.style.fontStyle   = tb.italic ? 'italic' : 'normal';
  content.style.color       = tb.color || '#18181A';
  content.oninput = () => { tb.text = content.innerText; };
  content.onclick = e => { e.stopPropagation(); };

  // Resize handle
  const resize = document.createElement('div');
  resize.className = 'dtb-resize';

  box.appendChild(handle);
  box.appendChild(content);
  box.appendChild(resize);
  layer.appendChild(box);

  // ── Drag to move ──
  let dragOffX = 0, dragOffY = 0, dragging = false;
  handle.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragging = true;
    const r  = box.getBoundingClientRect();
    dragOffX = e.clientX - r.left;
    dragOffY = e.clientY - r.top;
    box.classList.add('selected');

    const onMove = ev => {
      if (!dragging) return;
      const frame = document.getElementById('page-frame');
      const fr    = frame.getBoundingClientRect();
      const nx    = Math.max(0, Math.min(ev.clientX - fr.left - dragOffX, vpW - 40));
      const ny    = Math.max(0, Math.min(ev.clientY - fr.top  - dragOffY, vpH - 30));
      box.style.left = nx + 'px';
      box.style.top  = ny + 'px';
      tb.x = nx;
      tb.y = ny;
    };
    const onUp = () => {
      dragging = false;
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup',   onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup',   onUp);
  });

  // ── Resize ──
  let resizing = false, resOffX = 0, resOffY = 0, resW0 = 0, resH0 = 0;
  resize.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    resizing = true;
    resOffX  = e.clientX;
    resOffY  = e.clientY;
    resW0    = box.offsetWidth;
    resH0    = box.offsetHeight;

    const onMove = ev => {
      if (!resizing) return;
      const nw = Math.max(80,  resW0 + (ev.clientX - resOffX));
      const nh = Math.max(40,  resH0 + (ev.clientY - resOffY));
      box.style.width    = nw + 'px';
      box.style.minHeight = nh + 'px';
      tb.w = nw;
      tb.h = nh;
    };
    const onUp = () => {
      resizing = false;
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup',   onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup',   onUp);
  });

  return box;
}

function deleteTextbox(idx) {
  saveUndo();
  textBoxes[currentPage - 1].splice(idx, 1);
  rebuildTextboxes();
  updateAnnList();
}

// ── Select text item to edit ───────────────────────────────────────────────
function selectTextItem(localIdx) {
  if (mode !== 'edittext') return;
  const ti  = textItems[localIdx];
  const key = `${currentPage}_${ti.idx}`;
  selectedItem = { localIdx, ti };

  // populate panel
  const existing = textEdits[key];
  document.getElementById('rp-tip').style.display   = 'none';
  document.getElementById('edit-panel').classList.remove('hidden');
  document.getElementById('orig-chip').innerHTML    = `<strong>Original:</strong> ${escHtml(ti.str)}`;

  const ta = document.getElementById('edit-ta');
  ta.value = existing ? existing.replacement : ti.str;

  // restore font props from existing edit or defaults
  if (existing) {
    document.getElementById('fp-font').value    = existing.font || 'Helvetica';
    document.getElementById('fp-size').value    = existing.size || Math.round(ti.fontSize);
    document.getElementById('fp-color').value   = existing.color || '#000000';
    editProps.bold   = existing.bold   || false;
    editProps.italic = existing.italic || false;
  } else {
    document.getElementById('fp-font').value  = 'Helvetica';
    document.getElementById('fp-size').value  = Math.round(ti.fontSize) || 14;
    document.getElementById('fp-color').value = '#000000';
    editProps.bold   = false;
    editProps.italic = false;
  }
  syncStyleBtns();
  ta.focus();
  ta.select();
  redrawOverlay();
}

function syncStyleBtns() {
  document.getElementById('st-bold').classList.toggle('active',   editProps.bold);
  document.getElementById('st-italic').classList.toggle('active', editProps.italic);
}

function toggleBold()   { editProps.bold   = !editProps.bold;   syncStyleBtns(); }
function toggleItalic() { editProps.italic = !editProps.italic; syncStyleBtns(); }

function applyTextEdit() {
  if (!selectedItem) return;
  const ti      = selectedItem.ti;
  const newText = document.getElementById('edit-ta').value;
  if (!newText.trim()) return;
  const key = `${currentPage}_${ti.idx}`;

  saveUndo();
  textEdits[key] = {
    replacement: newText,
    orig:     ti.str,
    x:        ti.x,
    y:        ti.y,
    w:        ti.w,
    h:        ti.h,
    fontSize: ti.fontSize,
    font:     document.getElementById('fp-font').value,
    size:     parseInt(document.getElementById('fp-size').value),
    bold:     editProps.bold,
    italic:   editProps.italic,
    color:    document.getElementById('fp-color').value,
    pageNum:  currentPage,
  };

  buildTextLayer();
  redrawOverlay();
  updateEditList();
  cancelEdit();
}

function cancelEdit() {
  selectedItem = null;
  document.getElementById('rp-tip').style.display   = '';
  document.getElementById('edit-panel').classList.add('hidden');
  redrawOverlay();
}

// ── Update lists ───────────────────────────────────────────────────────────
function updateEditList() {
  const list    = document.getElementById('edit-list');
  const entries = Object.entries(textEdits);
  document.getElementById('edit-count').textContent = entries.length;

  if (!entries.length) { list.innerHTML = '<p class="rp-empty">No edits yet.</p>'; return; }
  list.innerHTML = '';
  entries.forEach(([key, ed]) => {
    const item = document.createElement('div');
    item.className = 'rp-item';
    item.innerHTML = `
      <div class="orig">${escHtml(ed.orig.slice(0,40))}${ed.orig.length > 40 ? '…' : ''}</div>
      <div class="repl">${escHtml(ed.replacement.slice(0,40))}${ed.replacement.length > 40 ? '…' : ''}</div>
      <div class="pgtag">Page ${ed.pageNum} · ${ed.font} ${ed.size}pt</div>
      <button class="del-btn" onclick="removeEdit('${key}',event)" title="Remove">×</button>`;
    list.appendChild(item);
  });
}

function removeEdit(key, e) {
  e.stopPropagation();
  saveUndo();
  delete textEdits[key];
  buildTextLayer();
  redrawOverlay();
  updateEditList();
}

function updateAnnList() {
  const list  = document.getElementById('ann-list');
  const allAnns  = annotations.flat();
  const allBoxes = textBoxes.flat();
  const total = allAnns.length + allBoxes.length;
  document.getElementById('ann-count').textContent = total;

  if (!total) { list.innerHTML = '<p class="rp-empty">No annotations yet.</p>'; return; }
  list.innerHTML = '';

  annotations.forEach((pAnns, pi) => {
    pAnns.forEach((a, ai) => {
      const item = document.createElement('div');
      item.className = 'ann-item';
      item.innerHTML = `<span>${a.type} — p.${pi + 1}</span>
        <button class="del-btn" onclick="removeAnn(${pi},${ai},event)">×</button>`;
      list.appendChild(item);
    });
  });

  textBoxes.forEach((pBoxes, pi) => {
    pBoxes.forEach((tb, tbi) => {
      const item = document.createElement('div');
      item.className = 'ann-item';
      item.innerHTML = `<span>textbox "${(tb.text||'').slice(0,16)}…" p.${pi+1}</span>
        <button class="del-btn" onclick="removeTextboxByPage(${pi},${tbi},event)">×</button>`;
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
function removeTextboxByPage(pi, tbi, e) {
  e.stopPropagation();
  saveUndo();
  textBoxes[pi].splice(tbi, 1);
  if (pi === currentPage - 1) rebuildTextboxes();
  updateAnnList();
}

// ── Mode ───────────────────────────────────────────────────────────────────
function setMode(m) {
  mode = m;
  ['edittext','addtext','highlight','rect','draw'].forEach(t => {
    document.getElementById('tool-' + t)?.classList.toggle('active', t === m);
  });

  const ic = document.getElementById('interact-canvas');
  const tl = document.getElementById('text-layer');

  if (m === 'edittext') {
    ic.style.pointerEvents = 'none';
    tl.style.pointerEvents = 'all';
    buildTextLayer();
    document.getElementById('rp-tip').textContent = 'Click any text on the PDF to edit it.';
  } else {
    tl.style.pointerEvents = 'none';
    tl.innerHTML = '';
    ic.style.pointerEvents = 'all';
    const tips = {
      addtext:   'Click anywhere to place a draggable text box.',
      highlight: 'Click and drag to add a highlight.',
      rect:      'Click and drag to draw a rectangle.',
      draw:      'Click and drag to draw freehand.',
    };
    document.getElementById('rp-tip').textContent = tips[m] || '';
  }
  cancelEdit();
  syncInteractCursor();
}

function syncInteractCursor() {
  const ic = document.getElementById('interact-canvas');
  ic.style.cursor = mode === 'addtext' ? 'text' : mode === 'edittext' ? 'default' : 'crosshair';
}

// ── View toggle ────────────────────────────────────────────────────────────
function setViewMode(vm) {
  viewMode = vm;
  document.getElementById('vt-desktop').classList.toggle('active', vm === 'desktop');
  document.getElementById('vt-mobile').classList.toggle('active',  vm === 'mobile');

  const scroller = document.getElementById('canvas-scroller');
  if (vm === 'mobile') scroller.classList.add('mobile-view');
  else                 scroller.classList.remove('mobile-view');

  renderPage(currentPage);
}

// ── Interact canvas events ─────────────────────────────────────────────────
function onInteractDown(e) {
  const pos = getPos(e);

  if (mode === 'addtext') {
    // Create a new draggable text box at click position
    saveUndo();
    const tb = { x: pos.x - 5, y: pos.y - 10, w: 160, h: 50,
                 text: 'Your text here', font: 'DM Sans, sans-serif',
                 fontSize: 14, bold: false, italic: false, color: '#18181A', pageNum: currentPage };
    textBoxes[currentPage - 1].push(tb);
    rebuildTextboxes();
    updateAnnList();
    return;
  }

  if (['rect','highlight','draw'].includes(mode)) {
    isDrawing  = true;
    drawStart  = pos;
    drawPoints = [pos];
  }
}

function onInteractMove(e) {
  if (!isDrawing) return;
  const pos = getPos(e);
  redrawOverlay();
  ovCtx.save();

  if (mode === 'rect') {
    ovCtx.strokeStyle = currentColor;
    ovCtx.lineWidth   = 2;
    ovCtx.setLineDash([5, 4]);
    ovCtx.strokeRect(drawStart.x, drawStart.y, pos.x - drawStart.x, pos.y - drawStart.y);
    ovCtx.setLineDash([]);
  } else if (mode === 'highlight') {
    const hc = currentColor === '#18181A' ? '#D97706' : currentColor;
    ovCtx.fillStyle = hexAlpha(hc, 0.38);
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

function onInteractUp(e) {
  if (!isDrawing) return;
  isDrawing = false;
  const pos = getPos(e);
  saveUndo();

  if (mode === 'rect') {
    annotations[currentPage - 1].push({
      type:'rect', x:drawStart.x, y:drawStart.y,
      w:pos.x-drawStart.x, h:pos.y-drawStart.y,
      color:currentColor, stroke:2,
    });
  } else if (mode === 'highlight') {
    const hc = currentColor === '#18181A' ? '#D97706' : currentColor;
    annotations[currentPage - 1].push({
      type:'highlight', x:drawStart.x, y:drawStart.y,
      w:pos.x-drawStart.x, h:pos.y-drawStart.y,
      color:hc,
    });
  } else if (mode === 'draw' && drawPoints.length > 1) {
    annotations[currentPage - 1].push({
      type:'draw', pts: drawPoints.slice(),
      color:currentColor, stroke:2,
    });
  }

  redrawOverlay();
  updateAnnList();
}

function getPos(e) {
  const r = document.getElementById('interact-canvas').getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

// ── Undo ────────────────────────────────────────────────────────────────────
function saveUndo() {
  undoStack.push({
    edits:      JSON.parse(JSON.stringify(textEdits)),
    anns:       JSON.parse(JSON.stringify(annotations)),
    boxes:      JSON.parse(JSON.stringify(textBoxes)),
  });
}

function undo() {
  if (!undoStack.length) return;
  const s     = undoStack.pop();
  textEdits   = s.edits;
  annotations = s.anns;
  textBoxes   = s.boxes;
  selectedItem = null;
  buildTextLayer();
  rebuildTextboxes();
  redrawOverlay();
  updateEditList();
  updateAnnList();
}

// ── Export PDF ──────────────────────────────────────────────────────────────
async function exportPDF() {
  const btn = document.getElementById('export-btn');
  btn.textContent = 'Exporting…';
  btn.disabled    = true;

  try {
    const { PDFDocument, rgb, StandardFonts } = PDFLib;
    const doc   = await PDFDocument.load(pdfOrigBytes);
    const fontH = await doc.embedFont(StandardFonts.Helvetica);
    const fontB = await doc.embedFont(StandardFonts.HelveticaBold);
    const fontI = await doc.embedFont(StandardFonts.HelveticaOblique);
    const fontBI = await doc.embedFont(StandardFonts.HelveticaBoldOblique);
    const fontT = await doc.embedFont(StandardFonts.TimesRoman);
    const fontC = await doc.embedFont(StandardFonts.Courier);

    const fontMap = {
      'Helvetica':       { n: fontH, b: fontB, i: fontI, bi: fontBI },
      'Times New Roman': { n: fontT, b: fontT, i: fontT, bi: fontT  },
      'Courier New':     { n: fontC, b: fontC, i: fontC, bi: fontC  },
    };
    function resolveFont(fontName, bold, italic) {
      const fm = fontMap[fontName] || fontMap['Helvetica'];
      if (bold && italic) return fm.bi;
      if (bold)           return fm.b;
      if (italic)         return fm.i;
      return fm.n;
    }

    const pages = doc.getPages();

    for (let pi = 0; pi < totalPages; pi++) {
      const page   = pages[pi];
      const pw     = page.getWidth();
      const ph     = page.getHeight();
      const pdfPg  = await pdfDoc.getPage(pi + 1);
      const scale  = viewMode === 'mobile' ? 0.6 : pageScale;
      const vp     = pdfPg.getViewport({ scale });
      const sx     = pw / vp.width;
      const sy     = ph / vp.height;

      // text edits
      Object.values(textEdits).forEach(ed => {
        if (ed.pageNum !== pi + 1) return;
        const pad = 3;
        page.drawRectangle({
          x:      (ed.x - pad) * sx,
          y:      ph - (ed.y + pad) * sy,
          width:  (ed.w + 20 + pad * 2) * sx,
          height: (ed.h + pad * 2 + 4) * sy,
          color:  rgb(1, 1, 1),
          borderWidth: 0,
        });
        const fs   = Math.max((ed.size || ed.fontSize) * sx * 0.88, 5);
        const font = resolveFont(ed.font, ed.bold, ed.italic);
        const col  = hexToRgbF(ed.color || '#000000');
        page.drawText(ed.replacement, {
          x:    ed.x * sx,
          y:    ph - ed.y * sy + 2,
          size: fs,
          font,
          color: rgb(...col),
        });
      });

      // annotations
      (annotations[pi] || []).forEach(a => {
        const col = hexToRgbF(a.color || '#2D6BE4');
        if (a.type === 'rect') {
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
          for (let k = 0; k < a.pts.length - 1; k++) {
            const p1 = a.pts[k], p2 = a.pts[k + 1];
            page.drawLine({
              start: { x: p1.x * sx, y: ph - p1.y * sy },
              end:   { x: p2.x * sx, y: ph - p2.y * sy },
              thickness: (a.stroke || 2) * sx,
              color: rgb(...col),
            });
          }
        }
      });

      // text boxes
      (textBoxes[pi] || []).forEach(tb => {
        const font = resolveFont('Helvetica', tb.bold, tb.italic);
        const col  = hexToRgbF(tb.color || '#18181A');
        const fs   = Math.max((tb.fontSize || 14) * sx * 0.88, 5);
        const lines = (tb.text || '').split('\n');
        lines.forEach((ln, li) => {
          page.drawText(ln, {
            x:    tb.x * sx,
            y:    ph - (tb.y + 20 + li * (tb.fontSize || 14) * 1.3) * sy,
            size: fs,
            font,
            color: rgb(...col),
          });
        });
      });
    }

    const bytes = await doc.save();
    const blob  = new Blob([bytes], { type: 'application/pdf' });
    const url   = URL.createObjectURL(blob);
    const a     = document.createElement('a');
    a.href     = url;
    a.download = 'argPdfEditor_export.pdf';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  } catch (err) {
    console.error(err);
    alert('Export failed: ' + err.message);
  }

  btn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg> Export PDF`;
  btn.disabled   = false;
}

// ── Helpers ─────────────────────────────────────────────────────────────────
function hexAlpha(hex, alpha) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

function hexToRgbF(hex) {
  if (!hex || hex === '#FFFFFF' || hex === '#ffffff') return [1, 1, 1];
  return [
    parseInt(hex.slice(1, 3), 16) / 255,
    parseInt(hex.slice(3, 5), 16) / 255,
    parseInt(hex.slice(5, 7), 16) / 255,
  ];
}

function escHtml(str) {
  return (str || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}
