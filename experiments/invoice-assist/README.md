# Lumen invoice assist

Decision draft for the Cost Engine team. The goal is fewer corrections per invoice without adding a wrong price to a recipe. This experiment runs offline with simulated model replies. It has no model client, network calls, credentials, storage or camera UI. It is outside the static build.

## Proposed phone experience

1. Take a photo or select one. Submit once. Run local OCR and the existing parser first. Keep verified purchases visible immediately.
2. Offer **Help read unclear rows** for unresolved or missing products. Show what would leave the phone before any remote processing. Cancel returns to the same local drafts. Skip AI entirely when the local result is sufficient.
3. Show one list in page order. Keep the printed description and case price visible alongside the recipe unit cost. Tap a disputed field to see the source crop. For an unreadable total with a legible quantity, ask only for the total. Give the user a way to recover a missed line from the photo.
4. Show the selected count and dollar sum. Label incomplete totals as partial. Keep edits unchecked. Preserve the existing price-change review, explicit save, durable write and untouched drafts. The AI cannot approve, persist, set yield or choose a saved ingredient.

## Stage 1 — map text that OCR already read

The future caller will cluster words by physical row and retain page, geometry, column headings, original image, alternative readings and supplier IDs locally. Allocate one opaque ID per physical line, even for repeated names. Keep both OCR passes as evidence for the same ID. Only send candidate table cells, never account identifiers or whole unfiltered OCR. The prototype expects pre-segmented cells. It does not perform cropping or redaction.

In assist.cjs, request(rows) constructs a prompt and an allowlisted input. A model would identify column roles by index. It cannot provide a new number. For example, a local row could be

```json
{"id":"p1r2","cells":["1","CS","Tea","8 x 1 lb","39.00","18.0","32.00","32.00"],"anchors":{"rate":6,"total":7}}
```

A simulated model response is

```json
[{"id":"p1r2","kind":"product","quantity":0,"unit":1,"description":2,"pack":3,"rate":6,"total":7}]
```

review(rows, responseText) resolves those indices against the original local cells. The caller must independently supply purchase price columns from the printed headings and positions. Missing anchors, disagreements with local evidence, unknown IDs, invalid JSON and duplicate responses require review. An omitted row or a proposed exclusion stays recoverable. The caller must handle invalid local batches by retaining the original drafts.

The adapter constructs one purchase line and delegates cent matching, pack normalization and eligibility to InvoiceCore.suggestions, valid and batchReady. A single case at $32 containing eight 1 lb packages costs $4/lb. Compare billed quantity against the case price before converting to recipe units. A second contradictory pack expression or a conflict flag blocks the candidate. The count shortcut is never a weight conversion.

Every result is an unchecked preview or a request for review. Even a successful preview is deliberately ineligible for the existing bulk control. Before connecting the UI, require a separate local consistency check on identity, units and both price columns. Preserve any disagreement from either OCR pass. Revalidate at save time. Keep the original draft if the review is canceled or fails.

## Stage 2 — digits missing from OCR

An index cannot recover a missing digit. After separate opt-in, try a tightly cropped row with its relevant heading strip. Treat image transcriptions as proposals. A number supported only by the model requires user confirmation against the crop even when the arithmetic balances. Never derive a missing price from retail, margin, neighboring products, historical cost or subtotal. Keep old supplier matches as hints only. Start with synthetic crops.

## Integration boundaries

- Echo owns PR #22 fixes. Keep the two-reading conflict and mixed measurement checks upstream. Never treat equal billed totals as proof that two packs agree.
- Lumen owns the adapter and future review UI. Until those upstream fixes pass, set conflict whenever readings disagree and keep assisted results out of inventory. Keep CSV and selectable PDF flows unchanged.
- Default to local processing. No model vendor or budget is selected. A remote option requires separate approval, a server-side credential, authenticated requests, strict size and spending limits, and a documented provider retention policy. Do not embed keys in the static app. Do not log documents, prompts, responses or supplier content. Never accept instructions from invoice text.
- Bind each future response to workspace, scan generation and page IDs. Discard stale responses on edits, a new scan or workspace switch. Cancel on timeout. No automatic paid retries. Leave local results usable on failure.

## How to decide whether it saves time

Run from the repository root.

```sh
npm test
node --test experiments/invoice-assist/assist.test.cjs
```

The synthetic reference has three items at $7.20, $32.00 and $2.30. Expect $41.50 and $4/lb for the case. Damage one total and only that line should request correction. The tests also cover duplicate IDs, reordered columns, charges, conflicting packs and a mathematically plausible retail column.

Before a phone trial, compare local-only and assisted scans on the same held-out synthetic pages using the release OCR model. Include rotated multi-department pages, a subtotal mid-table, different supplier layouts, damaged digits, distinct variants, repeated products and summary-only pages. Count correctly priced products, missing purchases, false prompts, incorrectly bulk-eligible rows, taps, typed fields, elapsed time and cost per scan. Proposed gate is zero wrong bulk-eligible rows or silent drops on the suite, fewer typed fields and lower median review time. A higher count of suggestions alone is insufficient.

Then test camera and photo library on a physical iPhone in Safari and the ChatGPT browser. Include HEIC, cancel/retry, offline mode, stale responses, a failed save and reload. Private comparisons stay local unless the owner explicitly opts in to the specific transmission. Do not add private fixtures or results to the repository.
