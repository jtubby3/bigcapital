# Packing-slip correction memory and review explanations

## Approved direction and intent

The user chose correction memory and clearer review explanations, authorized implementation, and requested deployment to staging. Reuse the existing packing-slip review and attachment workflow. This document records implementation decisions within that direction; production remains untouched.

## Approach

Use explicit, persistent field corrections, rather than training a model. Automatic/bulk attachment does not teach the matcher. A trained ranking model and OCR retraining remain outside this release.

In the review dialog, offer specific differences between readable printed customer wording/delivery address wording and the selected invoice. Each correction is unchecked by default and shows the observed and canonical values. Save selected corrections atomically with a successful manual confirmation. Never learn from duplicate, failed, automatic, or bulk attachment. The server derives allowed corrections from the original saved scan and current selected invoice; arbitrary client-supplied replacements are rejected.

## Memory scope and matching

Store customer-label and delivery-address wording corrections in the tenant database, with customer ID, current customer name and complete saved shipping address, source slip, creator, and creation/revocation timestamps. A correction applies only while both canonical customer and address snapshots still agree. A changed customer/address makes it inactive for matching without changing existing attachments. An existing customer's actual name cannot be learned as another customer's alias. Address corrections must preserve all printed numeric tokens, including street number and ZIP, and must also be equivalent under a fixed standard street-abbreviation/formatting normalizer. Arbitrary street, directional or city changes remain review cases even when digits agree. No invoice number, quantity, unit, date, reference, or tracking values are rewritten.

Replay a saved correction only with independent support: a uniquely resolved, confidently read exact invoice number, or an independently read, complete, unique delivery address for customer-name wording. Ambiguous correction records do not apply. Preserve original OCR confidence and original scan bytes. Show which correction helped. Matching still runs every classification, grouping, eligibility, number, date, item, quantity and readable-conflict check. A correction cannot manufacture a full address or override a different printed invoice number.

Use memory only for ordinary scan batches and their current row revalidation. Scan-only/prepared confirmation snapshots retain their existing strict behavior. Include current correction records in matching cache identity; revalidate under the existing attachment transaction. Forgetting a correction affects future/pending matching, never deletes an existing document. Replacing/detaching/regrouping its source confirmation revokes the memory created by that source.

## Controls and permissions

Add a Correction memory dialog on the packing-slip page with observed/canonical values, customer and a Forget action. Read requires current packing-slip view access; saving and forgetting require existing packing-slip edit access. All storage and queries use the tenant connection. Forget is idempotent and retains an audit row. No raw scans or customer records are sent to external services.

## Review explanations

Retain the existing string-reason API and display. Replace vague negative reasons with specific comparisons: printed vs saved customer/address/reference/date, unknown item label, explicit unit difference, and shipped quantity vs invoice quantity. Surface exact-number candidate conflicts on the row itself, not only deep in candidate details. Low number confidence states the actual reading percentage and applicable threshold/support requirement. Missing optional evidence is distinct from a conflict. Do not present OCR quality as match probability.

## Validation and rollout

Regression tests cover opt-in learning, source-derived validation, tenant storage, changed snapshots, ambiguous aliases, real numeric/customer conflicts, no self-training, revocation, stale versions/fingerprints, rollback on attachment failure, and cache refresh after forgetting. UI interaction checks cover correction selection/reset, disabled states, payloads, memory display and forgetting. Run server suite, web typecheck, UI checks, credential scan and trusted push CI. Preserve newer staging releases, deploy both immutable images with the staging helper, validate synthetic memory lifecycle and conflict safeguards, and recheck batch 18 without creating real attachments.

Builder clarifications: independent support comes from raw evidence before any replay; known-customer checks include tenant contacts without invoices. Identical active observed wording mapping to different targets is ambiguous. A deduplicated memory belongs to its first source; revoking that source conservatively revokes the shared rule. Forget locks against in-flight matching transactions.

If generic attachment removal makes the original source unusable, a later explicit Remember replaces that inactive source and retains its audit row. Source lookup uses a current locking read so a rule created after the confirmation transaction snapshot cannot silently block relearning. Live first-source ownership is preserved.
