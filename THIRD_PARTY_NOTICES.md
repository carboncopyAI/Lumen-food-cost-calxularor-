# Third-party notices

The Lumen application source is MIT licensed. Bundled dependencies retain their
own licenses and notices.

- [PDF.js / pdfjs-dist](https://github.com/mozilla/pdf.js) — Apache License 2.0.
  Its distributed license, font notices, CMaps and WASM notices are copied into
  the static build.
- [Tesseract.js](https://github.com/naptha/tesseract.js) and
  [Tesseract.js-core](https://github.com/naptha/tesseract.js-core) — Apache
  License 2.0. Distributed license and bundled notice files are copied into
  the static build.
- [English trained data](https://github.com/naptha/tessdata), distributed via
  the pinned `@tesseract.js-data/eng` npm package. The package's license notice
  is preserved when present. The Tesseract language data project is available
  at https://github.com/tesseract-ocr/tessdata_best.

These libraries and language assets are served from the same website as the
app. The app does not send invoice content to those projects or to a remote
OCR service.
