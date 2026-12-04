# Invoice number as the primary packing-slip match

**User-requested design:** A confidently read invoice number that identifies exactly one issued invoice is sufficient. Customer name is optional supporting evidence and remains part of existing fallback routes when no usable number is available. Readable contradictory details, duplicate numbers, draft invoices and incomplete page groups still require review. Preserve explicit attachment confirmation and current OCR thresholds.

**Implementation:** Change the shared matcher once; remove the now-redundant corroboration gate. Keep customer and independent-reader evidence explanatory rather than mandatory. No UI, schema, settings or dependency changes.

- [x] Write failing tests for no customer name, uncertain customer name, shared address, numbered continuation pages and a low-confidence invoice number. Retain customer fallback and all real-conflict tests.
- [x] Implement the smallest complete change; run matcher, OCR, confirmation and full server tests, source credential check and focused review.
- [x] Replay batch18 inside staging without exporting customer data or changing records.
- [ ] Push to the approved fork's staging-prefixed branch; require complete CI and correct Paddle images. Reserve the existing deployment lock to preserve the live base, checkpoint and deploy with the standard guards. Recheck batch18 and report the fresh count without attaching PDFs.

Validation so far: the initial five number-only regression failures were observed before implementation. Focused matching/OCR/confirmation tests pass (167). In-place staging replay increased batch 18 from 5 to 9 verified slips out of 12; table checksums were unchanged. Clear address contradictions retain review even with borderline OCR labels.

Full server validation: 140 suites, 931 tests passed, including native scanner integration. Tracked-source credential check and formatting checks passed.
