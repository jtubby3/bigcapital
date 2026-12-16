# Wrapped vendor PDF text implementation plan

Goal: Recover complete printed descriptions and continuation lines without modifying existing reviews.

Architecture: Ignore finite PDF word boxes outside the page, preserving strict validation of malformed coordinates. Prefer complete, correctly bounded embedded description fragments within each product boundary and retain OCR fallback for partial/image-only PDFs. Keep printed word spacing rather than guessing missing characters.

Scope: packing_scan_linux.py, vendorInvoiceParser.ts and their adjacent tests. Existing isolated staging branch. No new dependencies, schema changes or data backfills.

- [x] Add regressions for off-page barcode, missing final letter, column bleed, adjacent products and partial text layers. Verify failures.
- [x] Implement bounded PDF word filtering and complete description selection. Verify Python and vendor suites.
- [ ] Review full diff and run credential guard. Build trusted CI images and deploy staging only.
- [ ] Re-read original PDF without saving a scan, verify 23 products and financial values, then compare protected record checksums.

Approved single-review merge is separate: scan 1 version 7 now retains 23 active rows and all five confirmations. Preserve it through deployment.

Validation: The original three-page PDF recovers 188/142/47 text fragments. All 23 product codes, shipped quantities, unit prices and amounts match the previous extraction. Native description restores missing final R, removes OCR pack-column bleed and reads ounce text accurately. Printed midword spacing is preserved without guessing joins. Reviewer requested same-line partial-text regression, now guarded with horizontal and character coverage.
