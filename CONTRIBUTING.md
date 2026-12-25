# Contributing to Lumen Cost Engine

Lumen Cost Engine is a local-first food costing prototype for small kitchens.
Practical bug reports and incremental contributions are welcome.

## Start here

1. Fork and clone this repository.
2. Run `npm install`, `npm run build`, and `npm start`; open http://localhost:8000, and select
   **Try demo kitchen**.
3. Run `npm test` (requires Node, no dependency installation).
4. For browser changes, run `npm run build`, `npx playwright install chromium`,
   and `npm run test:browser`.
5. Run `npm run build` and check the contents of `dist/`.

## Pull requests

- Explain the problem being solved and include a reproducible example.
- Add a regression test for costing or import changes.
- Keep existing measurement units and rounding semantics consistent.
- Clarify whether tests actually passed or are awaiting a suitable runner.
- Use synthetic data only. Do not commit invoices, prices from a real supplier,
  exported workspaces, personal information, or tokens.

## Useful first contributions

- Accessibility labels and keyboard navigation.
- CSV schema validation and duplicate resolution.
- Mobile Safari/Android browser testing.
- Versioned backup validation and migration tests.
- Clear cost rounding and unit conversion tests.

This project uses the MIT license. Contributions to this repository are made
under that license.
