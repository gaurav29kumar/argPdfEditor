# argPdfEditor

A professional, browser-based PDF editor. No server required — everything runs locally.

## Features

| Feature | Details |
|---|---|
| **Edit existing text** | Click any text → white-cover + replacement with full font controls |
| **Font controls** | Font family, size, **Bold**, *Italic*, colour picker + quick swatches |
| **Add text boxes** | Draggable, resizable boxes — move by handle, resize from corner |
| **Desktop / Mobile view** | Toggle button switches render scale; Mobile wraps in device frame |
| **Highlight** | Drag to highlight any region in colour |
| **Shapes** | Rectangle annotations |
| **Freehand draw** | Pen tool |
| **Undo** | Ctrl+Z undoes any action |
| **New File** | Always-visible nav button to load another PDF |
| **Export PDF** | Downloads a new PDF with all edits embedded |

## How to Run

### Option 1 — VS Code Live Server (recommended)

1. Open the `argPdfEditor/` folder in VS Code
2. Install **Live Server** extension (by Ritwick Dey)
3. Right-click `index.html` → **Open with Live Server**
4. Opens at `http://127.0.0.1:5500`

### Option 2 — Python

```bash
cd argPdfEditor
python -m http.server 8080
# open http://localhost:8080
```

### Option 3 — Node.js

```bash
cd argPdfEditor
npx serve .
```

> ⚠️ Do NOT open `index.html` directly via `file://` — PDF.js needs an HTTP server.

## Files

```
argPdfEditor/
├── index.html   — structure & markup
├── style.css    — all styling (DM Sans font, refined editorial design)
├── app.js       — all JavaScript (PDF.js + pdf-lib logic)
└── README.md    — this file
```

## Keyboard Shortcuts

| Key | Action |
|---|---|
| `E` | Edit Text tool |
| `T` | Add Text tool |
| `H` | Highlight tool |
| `R` | Rectangle tool |
| `D` | Draw tool |
| `Ctrl+Z` | Undo |
| `Escape` | Cancel current edit |

## Tech Stack

- [PDF.js 3.11](https://mozilla.github.io/pdf.js/) — render & extract text positions
- [pdf-lib 1.17](https://pdf-lib.js.org/) — embed edits into exported PDF
- [DM Sans](https://fonts.google.com/specimen/DM+Sans) — UI font (Google Fonts CDN)

No npm, no build step.
