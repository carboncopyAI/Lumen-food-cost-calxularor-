# Changelog

## Unreleased — desktop PDF/CSV invoice import

- Restore a desktop-only **Import PDF or CSV** control in Import & Scan, on top of the one-bar camera layout. It appears only on windows wider than 720 px with a fine pointer; phones and touch devices keep the camera and upload bar unchanged.
- Imported PDF and CSV lines become the same unchecked invoice items as a photo scan and still require checking and approval. CSV rows keep supplier CSV barcode matching, saved-yield retention and duplicate-barcode checks.
- Restore selectable PDF text extraction and local OCR for scanned PDF pages, using the previously pinned pdfjs-dist 5.6.205 (no new dependency). Ship the synthetic sample invoice PDF again, beside the sample supplier CSV.
- Report empty files, non-PDF/CSV files, unreadable or password-protected PDFs, CSV column errors and scanned PDFs with no text layer that OCR cannot read, without discarding earlier invoice items.
- Photo selection still accepts photos only; a PDF chosen as a photo is still rejected.
- Update the README: the one-bar camera flow uses Take photo, Upload photo and Submit, and PDF/CSV import is desktop-only. The earlier note about opening More options no longer applies, because that panel was removed.

## Unreleased — invoice scan recovery

- After a failed scan or a scan with no readable purchase lines, open More options so pasted text and manual invoice lines stay reachable.

## Unreleased — iPhone and multi-photo invoice selection

- Select up to five photos of one invoice or a single PDF; process photos sequentially with a shared local OCR worker.
- Accept HEIC/HEIF when the browser can decode it, with explicit screenshot/JPEG fallback on decode failure.
- Validate file types, limits, and mixed PDF/photo selections before extraction; show selected names and progress.
- No invoice file is uploaded; every extracted line still requires manual review.

## Unreleased — durable manual kitchen changes

- Require persistent storage before manual ingredient and recipe saves, deletions, recipe duplication, supplier code removal, barcode linking and price-watch threshold changes.
- Preserve existing data, menu costs and open editor fields on storage failure; report an explicit error and allow retry.
- Keep the sample/workspace preview path separate; no cloud storage or multi-tab conflict protection.
- Add regression coverage that new, demo and earlier saved workspaces still persist manual edits, and that preview-only barcode and threshold failures stay explicit.

## Unreleased — durable invoice approval

- Persist the complete proposed inventory before applying approved invoice/CSV updates or clearing the review.
- If storage is full, unavailable or the workspace was not saved, leave current records and pending lines untouched and report the failure.
- Add quota-failure, preview-only and retry regression coverage.

## Unreleased — supplier CSV integrity

- Strict CSV quoting, unique headers, record-width and decimal validation.
- Resolve conflicting name/barcode matches manually; prevent duplicate barcode writes and stale automatic matches.
- Preserve matched ingredient identity and saved yield when CSV yield is blank; show incoming and saved barcodes in review.
- Add synthetic CSV regression and browser coverage.
- Allow invoice and CSV price updates that keep an unchanged barcode already shared by legacy duplicate records; newly assigned duplicate barcodes are still blocked.

## Unreleased — legacy duplicate-barcode backup recovery

- Restore legacy backups whose ingredients share a barcode into the separate workspace, keeping every ingredient, ID and recipe reference, and warn about shared barcodes in the confirmation.
- Report ambiguous barcode lookups without selecting an ingredient. CSV rows carrying a shared barcode use the supplier CSV integrity matching, which requires an explicit match choice.
- Continue rejecting invalid barcode values and other malformed backup data.
- Keep the supplier CSV integrity rules when combined with backup recovery, and add a combined browser regression for restored duplicate barcodes.

## 0.8.1 — invoice-to-menu integrity

- Show draft and selected line totals and compare against a single explicit merchandise subtotal; flag missing or ambiguous subtotal and unmatched/limited extraction.
- Preview combined approved ingredient updates and their impact on current menu cost, food contribution margin and target selling price before confirmation.
- Share the validation/projection between review and commit; reject duplicate new ingredient names and stale extracted drafts.
- Add end-to-end photo and scanned-PDF regression cases through inventory, menu costing, price history, and report downloads.
- Preserve inventory purchase terms, existing sale prices and local-first data handling.

## 0.8.0 — Reports

- Add current ingredient cost, menu food contribution, and ingredient price history reports with local CSV downloads and print/PDF-ready previews.
- Filter reports by name and include workspace and generation timestamps in exports.
- Share the recipe evaluator between reports, editor and price watch; flag invalid or unpriced recipes and leave unavailable metrics blank.
- Escape formula-like text in CSV exports; preserve numeric values. Limit print previews to 200 matching rows while CSV retains all matches.
- Add core and browser tests for downloads, report scope, print layout and mobile-width previews.

## 0.7.0 — Price Watch

- Record bounded local price, quantity and yield history from manual edits and approved imports.
- Compare usable base-unit costs, with a configurable 10% default increase threshold and explicit handling of zero or incompatible costs.
- Estimate each flagged ingredient’s marginal cost per serving and food contribution margin impact; show menu items above their saved food-cost targets.
- Preserve history and threshold in backwards-compatible JSON backups; seed synthetic demo history only in new demo workspaces.
- Add regression and browser tests for approvals, thresholds, backup, and workspace isolation.

## 0.6.0 — supplier case and SKU review

- Convert explicitly labeled case/pack quantities and verify optional per-case prices against line totals.
- Add optional supplier and SKU fields, opt-in local SKU matching, and a synthetic case sample.
- Prevent ambiguous or incompatible automatic matches; preserve saved ingredient identity and yield on invoice updates.
- Show comparable usable-unit costs before approval; allow removal of saved supplier codes.
- Expand core and browser regression coverage.

## 0.5.0 — invoice extraction preview

- Add on-device selectable PDF text extraction and English OCR for photos and scanned PDFs.
- Self-host pinned PDF.js and Tesseract.js assets; no API keys or remote invoice processing.
- Add editable, unchecked ingredient suggestions and a final inventory approval stage.
- Reject ambiguous pack sizes and inconsistent line totals rather than guessing.
- Add synthetic sample PDF, expanded regression coverage, and updated security documentation.

## 0.4.3 — 2026-12-25

- Add a synthetic demo kitchen with a preconfigured recipe in a new workspace.
- Add a dependency-free static build and contribution/security guidelines.
- Guard against stale camera permission requests when switching workspaces or tabs.
- Expand core and real-browser regression tests.
- Add a GitHub Actions workflow for core tests, static build and Chromium tests.
- Deploy the public demo and link it from the README.

Validation: nine core regression tests and the Chromium test job passed in GitHub
Actions. The live demo was also opened and its synthetic recipe verified in a browser.

## 0.4.2 — 2026-12-25

- Restore the October v4.1 prototype as the initial public source.
- Calculate actual food-cost percentage and food contribution margin.
- Fix saving/rendering menu entries in strict mode.
- Reject duplicate CSV inventory matches and prevent pending imports crossing workspaces.
- Clear stale forms on workspace/backup changes and reject invalid inherited unit names.
- Add documented setup, synthetic CSV fixture, MIT license, and regression tests.

Validation: eight core tests passed on Node 24. The optional Playwright browser
suite is included, but the initial development environment had no usable browser
executable, so browser validation remains outstanding.
