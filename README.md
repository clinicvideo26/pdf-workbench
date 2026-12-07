# PDF Workbench

A browser-based PDF editor in a single `index.html`: a landing page with upload and drag-and-drop, then a full editor.

Live: https://pdf-workbench.onrender.com

 Everything runs client-side: the PDF never leaves the user's browser.

## Features

- Click existing text to edit it in place; click anywhere to add new text
- Highlight, underline, strike out, freehand, rectangle, ellipse, line, arrow, whiteout
- Signatures: draw, type, or upload a photo/scan. Background removal adapts to the paper colour and lighting, with a strength slider and live preview; empty space is trimmed
- Stamps: Approved, Paid, Received, Reviewed, Rejected, Confidential, Draft (dated today), or upload your own stamp image (background removed, with preview)
- Images: upload PNG/JPEG (logo, photo); placed at its real proportions
- Everything movable and resizable after placing (signatures, stamps and images keep their proportions; hold Shift to stretch). Text boxes move with the Move grip. Undo (Ctrl+Z), delete (Del)
- Find and replace across the document
- Fill form fields (text, checkbox, dropdown), flattened on download
- Rotate, remove, restore and reorder pages; append another PDF
- JPG/PNG to PDF: one image per page, reorder and turn images, A4 / Letter / same-as-image pages, margins; download directly or open in the editor. Phone photos are kept upright (EXIF orientation). In the editor, Pages → Add images as pages appends photos to the open PDF
- Scanned documents: "Make text editable" recognises the text in the browser (Tesseract OCR, English; the engine downloads once, about 10 MB). Each line can then be edited; edits use the paper's colour and the ink's colour so they blend into the scan
- Clicking any part of a line edits the whole line (PDFs often split lines into fragments); edited text keeps the original font family, weight and size
- Download the edited file

## Run locally

Open `index.html` in a browser. It needs an internet connection to load the libraries from cdnjs.

## Deploy

It's a static site with no build step.

- **Render**: New → Static Site → connect this repo. Build command: leave empty. Publish directory: `.`
- **Netlify**: Add new site → import this repo. Build command: leave empty. Publish directory: `.`

## Libraries

- [pdf.js](https://mozilla.github.io/pdf.js/) 3.11.174: rendering and text extraction
- [pdf-lib](https://pdf-lib.js.org/) 1.17.1: writing the edited PDF
- [Tesseract.js](https://tesseract.projectnaptha.com/) 5.1.1: text recognition for scanned pages (loaded only when used)

## Limitations

- Edited text is written in Helvetica, so it won't match the original font exactly.
- Editing or whiting out text covers it visually; the original text is still in the file underneath. Don't use Whiteout to redact confidential information.
- Objects placed before rotating a page don't rotate with it. Rotate pages first, then edit.
- Scanned pages need OCR first (English only); recognition can misread words, so check the edited lines.
- No AI or summarizing: the document is never sent anywhere.
