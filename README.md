# Lumen Cost Engine

A local-first, browser-based food costing tool for independent kitchens, delis,
and small food businesses. Record bulk ingredient purchases once, build recipes
from that inventory, and recalculate menu costs as supplier prices change.

**Status:** early prototype (v0.8.1), based on the October 2026 v4.1 build.
This is not a production accounting or point-of-sale system.

## Try the live demo

**[Launch Lumen Cost Engine](https://lumen-cost-engine-demo.onrender.com/)**

Choose **Try demo kitchen** to see a sample turkey cheddar sandwich and its
ingredient costs, suggested price, and food contribution margin. No login or
real business data is required. Demo changes are stored only in your browser.

[Automated test results](https://github.com/carboncopyAI/Lumen-food-cost-calxularor-/actions/workflows/test.yml)

## Run locally

No backend, API key or database is required. Build the static app once to
include its self-hosted PDF/OCR libraries and English language data.

```sh
npm install
npm run build
npm start
```

Open http://localhost:8000. A static HTTPS host is recommended for camera
scanning and browser storage. Choose **Try demo kitchen** to create synthetic
sample ingredients and a recipe in a new workspace without overwriting data.
Keep exported backups: inventory and recipes live in the current browser,
not a cloud account.

## Static deploy

`npm run build` copies the calculator, scripts, synthetic PDF and CSV examples,
and pinned third-party assets into `dist/`. Serve that folder on a static
HTTPS host. The build itself needs installed npm dependencies but does not
fetch external assets. PDF/OCR libraries and language assets load from your
own site only when used.

## Features

- Ingredient purchases with price, quantity, measurement unit and usable yield.
- Weight, volume and count conversions, with incompatible units rejected.
- Recipes with batch quantities, servings and extra packaging costs.
- Suggested prices based on target food cost; actual food-cost percentage and
  food contribution margin. Contribution excludes labor, rent, taxes, fees and
  other overhead and is **not** net profit.
- Supplier CSV import with explicit review and approval before inventory changes.
- Photo/PDF preview: selectable PDF text extraction and English OCR for photos and scanned PDF pages. Editable suggestions require review before inventory changes.
- Explicit case/pack conversion and opt-in supplier SKU matching, with existing ingredient identity and usable yield preserved by default.
- Local price history (manual, approved CSV and approved invoice changes), configurable normalized cost-increase alerts, and menu food-cost target monitoring.
- Downloadable CSV and print-friendly reports for saved ingredient costs, recipe food contribution, and price history.
- Local barcode matching; camera scanning requires a browser with BarcodeDetector
  support and camera permission. No external product-price lookup.
- Independent local workspaces and JSON backup import/export.

## Safe backup recovery

Export backup saves the active workspace's ingredient records, recipes, price
history, supplier mappings and price-watch threshold in a local JSON file. Keep
this file private; it is not encrypted. Import backup validates compatible
version 1–3 or unversioned records (8 MiB maximum) before showing a summary.
Unknown future versions, malformed purchase terms, invalid barcodes, duplicate IDs,
ambiguous supplier mappings and malformed recipe lines are rejected.

Older exports can contain two ingredients that share one barcode. These backups are
restored rather than rejected: every ingredient, ID and recipe reference is kept in
the new workspace, and the confirmation warns how many barcodes are shared. While a
barcode is shared, barcode lookup reports the ambiguity without selecting an
ingredient, and a CSV row carrying that barcode requires an explicit match choice.

Confirming the import creates a **new named workspace**, never replaces the
current kitchen, and switches to the restored copy. Cancel leaves the current
workspace unchanged. Recipes referencing deleted ingredients or incompatible
units are retained and flagged as needing attention. Persistent browser storage
must be available and have sufficient quota; keep your original backup.
This is a single-workspace restore, not cloud sync or multi-device backup.
Avoid importing concurrently in multiple tabs.

## Invoice import preview

1. Open **Import & Scan**. On a phone, tap **Take photo** to use the live camera, or **Upload photo** to choose up to five photos of the same invoice in page order (on iPhone, choose Photo Library and select the pictures together).
2. Tap **Submit** to read the selected photos on this device.
3. On a computer (a window wider than 720 px whose main pointer is a mouse or trackpad), **Import PDF or CSV** reads one supplier invoice PDF or one supplier CSV. Phones and touch devices keep the camera-and-upload bar only. Synthetic sample PDF and CSV files are linked beside that button.
4. Inspect the suggestions. Edit ingredient names, bulk
   quantities, units, line totals in USD, and usable yields. Check only verified
   lines; add missing items manually.
5. Send checked lines to inventory review, verify matches, and confirm the
   final update. No inventory changes occur before this approval.

The parser recognizes clear lines such as `Turkey breast 10 lb 48.00` and
`Cheddar cheese 10 lb 4.20 42.00` (quantity, unit, unit price, total).
Explicitly labeled case/pack lines are also supported:
- `Turkey breast 2 cases 6 x 5 lb 60.00 120.00` (60 lb total; optional per-case price must reconcile).
- `Sub rolls 2 cases 24 each 36.00` (48 rolls).
- `SKU TRK-10 | Turkey breast 2 cases 2 x 5 lb 100.00` (20 lb total).

The desktop sample invoice PDF and sample supplier CSV contain synthetic data. Enter a supplier name and an optional
SKU (tag the line as above, or enter it in the editable suggestion). During final review,
select **Remember verified supplier SKU** only for a verified match. Later imports can
match the same exact code within that supplier and workspace, even if descriptions change.
Exact normalized ingredient names are also suggested. Conflicting, duplicate or
incompatible matches require explicit selection. Existing ingredient names and usable
yield are retained unless the user explicitly edits the draft yield; new ingredients
default to 100%. Supplier mappings are stored locally with inventory and included in
backups; use **Forget supplier codes** on an ingredient to remove them.

Inconsistent line totals, unlabeled multipliers such as 2 x 5 lb, or unsupported formats
are not guessed. This is a generic explicit-layout parser, not a verified parser for
specific real suppliers.  A common OCR lookalike (1b for lb) is flagged as a possible correction, with the original text visible and the line unchecked. Invoices vary; expect some missing or incorrect OCR
suggestions and always compare with the original document. Yield defaults to 100%.

Desktop PDF/CSV import puts its lines into the same unchecked invoice items as a photo scan. Nothing reaches inventory until lines are checked and approved, and the same quantity, price, case-size, matching and duplicate checks apply. CSV rows keep the supplier CSV barcode matching, so a name/barcode conflict still needs an explicit match choice, and a blank CSV yield keeps the saved yield of a matched ingredient. A CSV is limited to 500 KB and 100 lines. Import errors (an empty file, a file that is not a PDF or CSV, a file named .pdf that is not a readable PDF, a password-protected PDF, a CSV with missing or wrong columns, or a scanned PDF with no text layer that OCR cannot read) are shown beside the button, and earlier invoice items are kept.

Limits: on a computer, one PDF up to 12 MB and 5 pages; up to 5 JPEG, PNG, WebP or HEIC/HEIF photos (24 MB each, 60 MB combined). HEIC/HEIF depends on the browser’s native image decoder; if it fails, use a cropped screenshot or JPEG. Photos are processed sequentially, in selection order, with one OCR worker. Avoid overlapping photos and review duplicate/missing lines. English OCR only. Scanned PDF pages with little selectable text fall back to OCR; mixed text/image pages may need a separate screenshot/photo. Large images are downscaled before OCR.
The first OCR use downloads same-origin engine/model assets; recognition
happens on-device. No invoice, extracted text, or photo is sent to a server.
Raw invoice data and drafts are not saved; changing workspaces clears them.

## Invoice-to-menu cost integrity

The invoice review now shows the draft line sum, selected line total and, when
a single explicit merchandise subtotal is detected, the difference from that
subtotal. Missing, multiple or mismatching subtotals are flagged for manual
review. It never treats the total due as the merchandise subtotal, and doesn't
allocate tax, freight, discounts or other invoice-level charges. Parser limits
and unmatched lines are disclosed. A matching subtotal is a cross-check, not
proof of correct OCR values or complete recognition. Edited extracted text
must be parsed again before approval.

The final inventory review previews **all selected** updates together, including
the number of new or existing ingredients, selected purchase-line total,
each affected recipe's food cost and food contribution per serving, food-cost
percentage, food contribution margin and calculated target selling price.
Unchecking a line or changing a match refreshes the projection.
The same validator and purchase-term projection drive the actual update.
Conflicting matches, duplicate new names, invalid purchase terms, and duplicate
supplier SKU assignments block approval. Existing ingredient identity and
unedited usable yield remain intact. No selling price is changed automatically.
The final invoice/CSV approval also requires persistent browser storage and a
saved workspace. The whole proposed inventory is written before inventory,
price history or linked recipe totals are changed in memory. If the write
fails (for example, insufficient browser storage), no update is applied and
reviewed rows remain in the open app for retry. Export your current kitchen
backup before freeing storage or reopening in another browser; pending review
rows are temporary and will not survive a reload.

Manual ingredient and recipe saves, deletion and recipe duplication, supplier
code removal, barcode linking and price-watch threshold changes use the same
durable-write guard. A failed write leaves the saved records and derived costs
unchanged, reports an explicit error and keeps an open editor's input for retry.
The demo and workspace initialization still support a temporary preview when
storage is blocked; saving kitchen edits or approving imports requires a
persisted workspace. Open the hosted app in a normal browser for actual edits.
This is not a guarantee against browser eviction or simultaneous edits in
multiple tabs. Export backups regularly.
Inventory here means saved purchasing terms and costs, not physical stock on
hand, sales or POS data.

Regression coverage includes photo OCR and scanned PDF OCR through subtotal
validation, dual approval (including cancellation), combined ingredient
updates, recalculated menu figures, retained sale prices, price history
and report export. Text PDF parsing is tested separately; tests use synthetic
invoices, not validated real supplier templates. Native iPhone Safari and
real-world supplier invoices still require field testing.

## Price Watch

Open **Price watch** (or create a fresh **Try demo kitchen** workspace for
synthetic history). Each approved ingredient purchase-term change records
price, quantity, measurement unit, usable yield, source and the app's
observation time. Invoice changes also record the supplier name if supplied.
Legacy inventory has no invented purchase dates: the first change records
the previous saved terms as an observed baseline. Renaming an ingredient or
saving unchanged purchase terms does not duplicate history.

- Costs compare in the same **usable** base unit, accounting for pack size and
  yield. A different measurement family is not comparable.
- The adjustable alert threshold defaults to a 10% increase from the latest
  prior observation; positive cost following zero cost is flagged separately.
- Affected recipes show the incremental food cost per serving and loss of
  food contribution margin in percentage points, holding other costs and
  current recipe quantities and selling prices constant. These are estimates,
  not historical sales or realized profit.
- Menu items whose calculated food-cost percentage exceeds their own target are
  listed independently of the ingredient alert threshold.
- The latest 100 observations per existing ingredient and threshold are
  stored in the current workspace and included in JSON backups. Deleting an
  ingredient deletes its history. Older backups remain supported. There are
  no background alerts, push notifications, cloud sync or actual sales data.

## Reports

Open **Reports** and select a report for the current workspace. Optionally
filter by ingredient or menu item name (case-insensitive). **Download CSV**
exports every matching record with the workspace and UTC generation timestamp.
**Print / Save PDF** opens the browser's system print dialog for up to 200
matching records; select the browser/OS PDF option if available. Narrow the
filter or use CSV for larger reports. No reports are uploaded.

- **Ingredient costs:** bulk price, quantity/unit, usable yield and normalized
  usable-unit cost, latest comparable change and status.
- **Menu food profitability:** batch/serving cost, saved selling price, target
  and actual food-cost percentage, calculated target price, food contribution
  per serving, and food contribution margin. Invalid recipes are flagged;
  without an actual selling price, price-dependent figures are blank.
- **Ingredient price history:** recorded UTC timestamps, source, optional
  supplier, purchase terms and normalized cost. Baselines and synthetic demo
  observations are labeled.

Reports read saved inventory and recipes only, not pending invoice drafts.
Menu calculations use the same shared evaluator as the calculator and Price
Watch. CSV values retain numeric precision; text resembling spreadsheet
formulas is prefixed with an apostrophe as a defensive measure. Treat exports
as private business data. These reports estimate food contribution, not
net profit, accounting records, sales, or historical realized margins.
Print/PDF availability depends on the browser and operating system.

## Example

A $48 purchase of 10 lb of an ingredient with 80% usable yield gives 128 usable
ounces at $0.375/oz. A recipe using 4 oz costs $1.50 before other ingredients or
packaging. At a 30% target food cost, its suggested price is $5.00.

A sample supplier CSV is available in [examples/supplier-template.csv](examples/supplier-template.csv).
Price means the total purchase price for the quantity, not price per unit.
Yield is a percentage; barcode is optional. A blank or omitted yield retains the saved
yield for a matched ingredient and defaults to 100% for a new one. Incoming
descriptions never rename matched ingredients. The importer accepts quoted CSV
(with embedded commas/newlines and doubled quotation marks), optional BOM, and
reordered headers. Each record must have the same field count as the header;
header names must be unique. Use plain unsigned decimal numbers (no currency
symbols or scientific notation) and supported measurement units. Barcodes are
kept as text, including leading zeros. Conflicting or duplicate name/barcode
matches, incompatible units and a changed saved barcode require explicit
resolution. A barcode already assigned to another ingredient or repeated
among selected lines blocks approval. Review projections before applying.
Unknown columns are ignored.

## Tests

```sh
npm test
npm install
npm run build
npx playwright install chromium
npm run test:browser
```

Core tests run without dependencies and exercise the prototype’s actual logic with
a minimal simulated DOM. Browser tests exercise the real app in a headless browser.
Set `CHROMIUM_PATH` to a system Chromium executable instead of installing
Playwright's bundled Chromium.

## Roadmap

- [ ] Strengthen CSV validation, backup schema/versioning, and duplicate handling.
- [x] Initial local PDF/image invoice extraction with human review.
- [x] Explicit case and multi-pack quantities; user-approved supplier SKU matching.
- [x] Local ingredient price history, normalized cost-increase watches and food-cost target alerts.
- [x] Downloadable cost, menu food contribution and price-history reports.
- [ ] Validate real supplier layouts, including case-price columns and mixed text/image PDFs.
- [ ] Add more accessibility, mobile-device, and browser compatibility tests.
- [ ] Evaluate optional authenticated cloud sync with clear privacy controls.

Invoice extraction remains an early preview. Cloud sync, account authentication,
and external product/price APIs are not implemented. Do not commit real invoices, backup data, supplier details, or
credentials to this repository.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for local development and review guidelines.
Security issues should be reported as described in [SECURITY.md](SECURITY.md).

Bug reports and small, tested changes are welcome. Include reproducible steps
and synthetic example data. Please avoid sharing private business records.
Licensed under the [MIT License](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for the PDF and OCR dependencies.
