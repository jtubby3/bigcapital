# Exact invoice number and customer matching

The user requests that an exact invoice number and matching customer name suffice, with review for actual contradictions rather than missing or uncertain optional evidence. This is a focused change to the shared matcher used by scanning, refresh and confirmation.

Use the existing normalization and confident invoice/customer readings. When one eligible invoice has that number and the printed customer matches, accept without requiring address, date, PO, tracking, item or unit evidence. Uncertain optional text is not a contradiction. A clear contradictory customer, address, saved reference/date, or item/quantity still blocks verification. Keep duplicate invoice-number, draft, page grouping and document identity guards. Missing-number fallback remains conservative. Attachment confirmation remains explicit.

Approaches: change the shared matcher once; avoid a UI override or disabling validation, which would disagree with confirmation or miss genuine conflicts. The requested rule supplies the design; no additional product decisions are needed.

Validate with real matcher tests, a saved batch-18 replay without attaching anything, and CI. Publish and deploy the tested change to isolated staging for the ongoing test; production remains separate.
