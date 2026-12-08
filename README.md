# PDF Workbench

A private, browser-based PDF editor: a landing page with a tools grid, then a full editor. Installable as an app and usable offline.

Live: https://pdf-workbench.onrender.com

 Everything runs client-side: the PDF never leaves the user's browser.

## Features

- Click existing text to edit it in place; click anywhere to add new text
- Highlight, underline, strike out, freehand, rectangle, ellipse, line, arrow, whiteout
- Signatures: draw, type, or upload a photo/scan. Background removal adapts to the paper colour and lighting, with a strength slider and live preview; empty space is trimmed
- Stamps: Approved, Paid, Received, Reviewed, Rejected, Confidential, Draft (dated today), or upload your own stamp image (background removed, with preview)
- Images: upload PNG/JPEG (logo, photo); placed at its real proportions
- Everything movable and resizable after placing (signatures, stamps and images keep their proportions; hold Shift to stretch). Text boxes move with the Move grip. Undo and redo for every change, including moves, resizes and typing (Ctrl+Z, Ctrl+Y / Ctrl+Shift+Z), delete (Del), save (Ctrl+S). The object toolbar can be dragged aside or flipped below the selection
- Find and replace across the document
- Fill form fields (text, checkbox, dropdown), flattened on download
- Rotate, remove, restore and reorder pages; append another PDF
- JPG/PNG to PDF: one image per page, reorder and turn images, A4 / Letter / same-as-image pages, margins; download directly or open in the editor. Phone photos are kept upright (EXIF orientation). In the editor, Pages → Add images as pages appends photos to the open PDF
- Scanned documents: "Make text editable" recognises the text in the browser (Tesseract OCR, English; the engine downloads once, about 10 MB). Each line can then be edited; edits use the paper's colour and the ink's colour so they blend into the scan
- Clicking any part of a line edits the whole line (PDFs often split lines into fragments); edited text keeps the original font family, weight and size
- Apply changes asks for the file name; Chrome and Edge open the system Save As dialog so you can pick the folder
- Installable (PWA) and works offline after the first visit; PDFs can be opened with it from the desktop when installed

## Create (letterheads, letters, invoices)

- **Company profile**, saved only in the browser: name, address, state, GSTIN, PAN, CIN, logo, signature and stamp (background removed), brand colour, bank details and UPI ID. Export/import a settings file to share with a team.
- **Letterheads**: six built-in designs (Classic, Modern, Bold band, Side strip, Minimal, Elegant) filled from the profile, or upload your own letterhead (PDF or image) and set its header and footer heights. Download a blank letterhead, write a letter on it (with signature and stamp), or put it behind every page of an existing PDF.
- **Invoices, quotations, proforma invoices**: automatic numbering per financial year (INV/2026-27/001), saved clients, HSN/SAC, GST rates 0–40%, CGST + SGST or IGST from the supplier state and place of supply, discount, round off, amount in words (lakh/crore), bank details, UPI QR code for the total, signature and stamp, three table layouts, multi-page with repeated headers. Download, or open in the editor for further changes.
- Note: businesses that must issue GST e-invoices (IRN and QR from the Invoice Registration Portal) need their accounting software for that; this tool doesn't connect to the portal.

## Converters (in the browser, nothing uploaded)

- **Compress PDF**: re-encodes photos and scans inside the PDF (Light / Recommended / Strong) while text stays text; "Maximum" turns each page into a compact image. Shows the size saving and keeps the original if it can't be made smaller.
- **Word to PDF**: lays out the .docx with docx-preview using the fonts that get embedded (Noto Sans / Noto Serif), then draws every word, list number, image, table border and shading as real PDF content. Headers and footers repeat on every page. Old .doc files must be saved as .docx first.
- **PDF to Word**: rebuilds paragraphs, font sizes, bold and italic, alignment, indents, tab-aligned columns, pictures, page size and margins, and repeated headers/footers into a .docx. Complex tables come out as text; scanned pages are added as pictures.

## Files

| Path | What it is |
|---|---|
| `index.html` | Landing page and editor (all app code) |
| `vendor/` | pdf.js and pdf-lib, served from this site (CDN only as fallback) |
| `fonts/` | Self-hosted Instrument Sans, Bricolage Grotesque, Dancing Script |
| `icons/`, `manifest.webmanifest` | App icons, social preview image, install manifest |
| `studio.js` | Create section: profile, letterheads, letters, invoices (loaded on first use) |
| `vendor/fontkit.min.js`, `vendor/fonts/`, `vendor/qrcode.js` | Unicode font (₹) embedding and UPI QR codes for generated documents |
| `tools.js` | Compress PDF, Word to PDF, PDF to Word (loaded on first use) |
| `vendor/jszip.min.js`, `vendor/docx-preview.min.js` | Reading and writing .docx files |
| `sw.js` | Service worker: offline support, network-first for pages |
| `privacy.html`, `terms.html`, `about.html` | Legal and about pages |
| `robots.txt`, `sitemap.xml` | Search engines |

## Run locally

Serve the folder (for example `python3 -m http.server`) and open http://localhost:8000. Opening `index.html` directly also works, without offline support.

## Deploy

It's a static site with no build step.

- **Render**: New → Static Site → connect this repo. Build command: leave empty. Publish directory: `.`
- **Netlify**: Add new site → import this repo. Build command: leave empty. Publish directory: `.`

## Libraries

- [pdf.js](https://mozilla.github.io/pdf.js/) 3.11.174: rendering and text extraction
- [pdf-lib](https://pdf-lib.js.org/) 1.17.1: writing the edited PDF
- [Tesseract.js](https://tesseract.projectnaptha.com/) 5.1.1: text recognition for scanned pages (loaded only when used)

## Security

- A Content-Security-Policy is set in each page: scripts only from this site (plus the jsDelivr OCR engine and the cdnjs fallback), no plugins, no form posting.
- No cookies, accounts, analytics or uploads.

## Limitations

- Edited text uses the closest standard PDF font (Helvetica, Times or Courier family), so it can differ slightly from an embedded custom font.
- Editing or whiting out text covers it visually; the original text is still in the file underneath. Don't use Whiteout to redact confidential information.
- Objects placed before rotating a page don't rotate with it. Rotate pages first, then edit.
- Scanned pages need OCR first (English only); recognition can misread words, so check the edited lines.
- No AI or summarizing: the document is never sent anywhere.
