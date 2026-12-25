# Lumen Cost Engine

A local-first, browser-based food costing tool for independent kitchens, delis,
and small food businesses. Record bulk ingredient purchases once, build recipes
from that inventory, and recalculate menu costs as supplier prices change.

**Status:** early prototype (v0.4.3), based on the October 2026 v4.1 build.
This is not a production accounting or point-of-sale system.

## Try the live demo

**[Launch Lumen Cost Engine](https://lumen-cost-engine-demo.onrender.com/)**

Choose **Try demo kitchen** to see a sample turkey cheddar sandwich and its
ingredient costs, suggested price, and food contribution margin. No login or
real business data is required. Demo changes are stored only in your browser.

[Automated test results](https://github.com/carboncopyAI/Lumen-food-cost-calxularor-/actions/workflows/test.yml)

## Run locally

No backend, API key, database, or frontend build is required. Select **Try demo kitchen** to load synthetic sample ingredients and a recipe in a fresh local workspace without overwriting any existing data.

```sh
python3 -m http.server 8000
```

Open http://localhost:8000 in a modern browser. A static HTTPS host is recommended
for camera scanning and persistent browser storage on mobile. Keep exported
backups: inventory and recipes live in the current browser, not a cloud account.

## Static deploy

Run `npm run build` to generate a minimal `dist/` directory with the calculator,
license, and synthetic CSV example. Serve that folder on a static HTTPS host.
The build does not install dependencies or contact external services.

## Features

- Ingredient purchases with price, quantity, measurement unit and usable yield.
- Weight, volume and count conversions, with incompatible units rejected.
- Recipes with batch quantities, servings and extra packaging costs.
- Suggested prices based on target food cost; actual food-cost percentage and
  food contribution margin. Contribution excludes labor, rent, taxes, fees and
  other overhead and is **not** net profit.
- Supplier CSV import with explicit review and approval before inventory changes.
- Local barcode matching; camera scanning requires a browser with BarcodeDetector
  support and camera permission. No external product-price lookup.
- Independent local workspaces and JSON backup import/export.

## Example

A $48 purchase of 10 lb of an ingredient with 80% usable yield gives 128 usable
ounces at $0.375/oz. A recipe using 4 oz costs $1.50 before other ingredients or
packaging. At a 30% target food cost, its suggested price is $5.00.

A sample supplier CSV is available in [examples/supplier-template.csv](examples/supplier-template.csv).
Price means the total purchase price for the quantity, not price per unit.
Yield is a percentage; barcode is optional.

## Tests

```sh
npm test
npm install
npx playwright install chromium
npm run test:browser
```

Core tests run without dependencies and exercise the prototype’s actual logic with
a minimal simulated DOM. Browser tests exercise the real app in a headless browser.
Set `CHROMIUM_PATH` to a system Chromium executable instead of installing
Playwright's bundled Chromium.

## Roadmap

- [ ] Strengthen CSV validation, backup schema/versioning, and duplicate handling.
- [ ] Implement secure PDF/image invoice extraction with human review.
- [ ] Add more accessibility, mobile-device, and browser compatibility tests.
- [ ] Evaluate optional authenticated cloud sync with clear privacy controls.

PDF/image selection currently shows the selected filename only. No OCR or PDF
extraction, cloud sync, account authentication, or external API calls are
implemented. Do not commit real invoices, backup data, supplier details, or
credentials to this repository.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for local development and review guidelines.
Security issues should be reported as described in [SECURITY.md](SECURITY.md).

Bug reports and small, tested changes are welcome. Include reproducible steps
and synthetic example data. Please avoid sharing private business records.
Licensed under the [MIT License](LICENSE).
