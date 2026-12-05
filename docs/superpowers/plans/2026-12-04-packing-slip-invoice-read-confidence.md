# Invoice-number reading confidence implementation plan

**Goal:** Show the scanner's actual invoice-number reading percentage beside each packing-slip status, as selected by the user.

**Architecture:** Carry an optional normalized OCR confidence value in existing match evidence. Use the lowest label/value reading across the group's nonempty printed invoice-number fields. This is reading confidence, not the probability that an invoice is correct. Preserve every matching, conflict and attachment rule. Paddle suggestions use the recovered reading. Old evidence without this field shows no invented percentage.

**Files:** Server match types and shared matcher; matcher/Paddle tests; webapp evidence type and existing status row. No migrations, dependency changes or new settings.

- [x] Add failing tests for exact, split label/value, multiple pages, review/conflicting evidence, absent number and Paddle rereads.
- [x] Carry optional `invoiceNumberConfidence` through accepted, review and boundary-downgraded evidence. Keep the existing JSON persistence path.
- [x] Show a neutral `Invoice read: 97%` badge beside the colored match status, with a tooltip explaining OCR confidence and the weakest reading across pages. Hide missing/invalid values.
- [ ] Run focused server tests, frontend typecheck, source credential and format checks. Push the tested commit and verify trusted CI.
- [ ] Deploy to isolated staging using the standard checkpoint and guards once the owner restores the expired SSH access. Verify the compiled matcher and served frontend bundle; preserve invoice/scan/document records and production.

**Additional approved shortcut:** Review rows also show `Attach to invoice #…` for their suggested invoice. The shortcut opens the existing manual confirmation dialog, fetches the exact invoice by ID with fresh fingerprint and details, and preselects it only after that opening's successful fetch. Search edits clear the selection. Verified rows retain the guarded direct attach route. File readiness, scan-only/cancelled batches, attached rows, permissions, versions, duplicate and fingerprint checks stay enforced. Invoice-items UI work was explicitly excluded.

**Review ruling:** Add a permission-guarded exact-ID candidate endpoint. Substring search is limited to 50 rows and cannot reliably retrieve a particular older invoice. Fresh-load gating avoids confirming from the global 30-second search cache.

Validation: 140 server suites / 942 tests passed. Frontend typecheck and the focused UI interaction self-check passed. Review findings on cached preselection and truncated search were fixed and re-reviewed. The UI check runs in Fork CI. Source credential and scoped formatting checks passed. Staging access currently requires the owner to restore the expired temporary authorization.
