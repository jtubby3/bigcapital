# Attach all matched packing slips

**Goal:** One button attaches the current batch's verified pending packing slips; review rows, OCR suggestions and existing attachments are excluded. OCR percentages remain labeled as invoice-number reading confidence.

**Design:** Reuse the guarded per-slip attach endpoint, processing sequentially with progress and an exact success/duplicate summary. Stop on failed revalidation, report completed work, and refresh the batch so remaining rows can be retried safely. Do not attach real batch18 documents during implementation/testing.

Normal legacy pending batches should show current primary matching results from saved OCR on ordinary load. Explicit Refresh may run the bounded extra OCR pass. Scan-only and prepared confirmation snapshots retain their existing behavior. Attachment checks validate full-file page groups before PDF extraction and again inside the transaction; prepared snapshots retain their verified evidence and invoice fingerprint guards. Saved display results are not authority for attachment.

- [x] Add regression tests for refreshed legacy matches, no implicit extra OCR, failed verification, stale saved evidence and full-file continuation boundaries.
- [x] Update primary refresh and attachment validation in the shared service.
- [x] Add verified-only batch selection, Attach all matched count/progress, safe failure reporting and UI interaction checks.
- [ ] Run focused/full tests, frontend typecheck and review. Push and deploy to staging with current release preservation and standard checkpoint/guards.
- [ ] Verify batch18's current eligible count read-only; retain existing associations and production unchanged.

Validation: 141 server suites / 964 tests passed. Frontend typecheck, packing-slip UI interaction checks, bulk progress/partial-failure checks and invoice-opening focus checks passed. Fresh-context review found no remaining important issues. Full-file match assessment is reused only for an identical tenant, source file, saved OCR and complete current invoice set; candidates are reloaded before extraction and inside each transaction. No real batch18 documents were attached during testing.
