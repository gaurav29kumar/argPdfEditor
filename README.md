# PDFEdit — Browser-Based PDF Editor

A fully client-side PDF editor. No server required. All processing happens in your browser.

## Features

- **Edit existing text** — click any text on the PDF to replace it in place
- **Add new text** — place text anywhere on the page
- **Draw shapes** — rectangles over content
- **Highlight** — drag to highlight text regions
- **Freehand draw** — annotate freely
- **Multi-page support** — thumbnail sidebar to navigate pages
- **Undo** — Ctrl+Z to undo any change
- **Export PDF** — download the edited PDF with all changes baked in

## How to Run

### Option 1 — VS Code Live Server (recommended)

1. Open the `pdf-editor` folder in VS Code
2. Install the **Live Server** extension (by Ritwick Dey) if you haven't already
3. Right-click `index.html` → **Open with Live Server**
4. The app opens at `http://127.0.0.1:5500`

### Option 2 — Python HTTP Server

```bash
cd pdf-editor
python -m http.server 8080
# then open http://localhost:8080
```

### Option 3 — Node.js serve

```bash
cd pdf-editor
npx serve .
# then open the URL shown in terminal
```

> **Important:** Do NOT open `index.html` directly as a `file://` URL.
> PDF.js requires an HTTP server due to browser security restrictions (CORS).

## File Structure

```
pdf-editor/
├── index.html   — app shell & HTML structure
├── style.css    — all styles
├── app.js       — all JavaScript logic
└── README.md    — this file
```

## How Text Editing Works

PDF.js extracts the exact position, size and content of every text item on the page.
When you click a text item and apply a replacement:

1. A white rectangle is drawn over the original text position on the overlay canvas
2. Your replacement text is rendered at the same position
3. On export, pdf-lib writes both the white cover rectangle and your new text
   into the PDF file at the correctly scaled coordinates

This means the exported PDF has the original text visually covered and
your replacement text rendered on top — it looks like a true edit.

## Keyboard Shortcuts

| Key          | Action        |
|--------------|---------------|
| Ctrl + Z     | Undo          |
| Escape       | Cancel edit   |
| Enter        | Apply edit    |

## Dependencies (loaded via CDN)

- [PDF.js 3.11](https://mozilla.github.io/pdf.js/) — PDF rendering & text extraction
- [pdf-lib 1.17](https://pdf-lib.js.org/) — PDF modification & export

No npm install needed.
