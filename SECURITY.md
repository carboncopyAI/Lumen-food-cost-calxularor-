# Security and privacy

This project runs locally in a browser. Currently supported data consists of
local workspace records, CSV import, locally processed invoice PDFs/images,
and backups. It has no backend, accounts, external pricing lookup, or cloud
invoice extraction. PDF and OCR assets are self-hosted; no invoice bytes are
sent to a remote service. Raw invoice text and drafts are held in memory and
cleared on workspace changes. Optional supplier names and SKU-to-ingredient mappings are saved only after explicit final approval; these local mappings are part of inventory backups and can be removed from the ingredient card. OCR can misread critical values; all extracted
lines require user review before inventory writes.

Never upload real invoices, private backup files, credentials, or customer
records in public issues or pull requests.

## Reporting issues

If you find a security vulnerability, use private vulnerability reporting
through the repository Security tab if it is enabled. Otherwise open a public
issue requesting a private contact channel, **without sensitive details or
exploit information**. Include minimal reproducible details through the private
channel once available.

## Limitations

Browser storage is not encrypted by the app and is not an authentication
boundary. Device/browser access and storage clearing can expose or remove
local data. Export backups to a trusted location. CSV imports require explicit
user review before changes are applied. The demo uses synthetic data only.

Price Watch stores up to 100 observations per ingredient in browser storage, including purchase terms, observation timestamps, source and an optional approved invoice supplier label. Backups include this history and the workspace threshold; treat backups as private business data. No background tracking or remote notifications occur.

Report CSVs and printed/PDF reports contain saved workspace business data and are generated locally. They are not posted to a server. Formula-like text in CSV fields is escaped defensively; use care when opening any spreadsheet file, and never share private reports publicly.

Invoice subtotal checks are advisory and cannot guarantee OCR accuracy. Menu projections are estimates from the current saved recipe inputs; they do not post payments, inventory stock transactions, POS changes or selling-price changes.

There is no production security guarantee. Report issues against the latest
main branch; fixes are best-effort during prototype development.
