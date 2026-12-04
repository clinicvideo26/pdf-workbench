# PDF Workbench

A browser-based PDF editor in a single `index.html`. Everything runs client-side: the PDF never leaves the user's browser.

## Features

- Click existing text to edit it in place; click anywhere to add new text
- Highlight, underline, strike out, freehand, rectangle, ellipse, line, arrow, whiteout
- Drawn signature and image stamps (PNG/JPEG)
- Everything movable and resizable after placing; undo (Ctrl+Z), delete (Del)
- Find and replace across the document
- Fill form fields (text, checkbox, dropdown), flattened on download
- Rotate, remove, restore and reorder pages; append another PDF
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

## Limitations

- Edited text is written in Helvetica, so it won't match the original font exactly.
- Editing works on text runs as pdf.js reports them; scanned (image-only) PDFs have no editable text.
- No AI or summarizing: the document is never sent anywhere.
