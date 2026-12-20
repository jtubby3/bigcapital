# Monthly vendor payments implementation plan

Use executing-plans with the approved design in ../specs/2026-12-20-monthly-vendor-payments.md.

Build the monthly check workflow in NestJS, tenant MariaDB and React. Reuse BillPayments, VendorCreditsApplyBills, vendor profiles, document viewers and existing purchase permissions. Staging only. Node 18. No new dependencies.

## Review focus
Rounding, stale or duplicate posting, tenant and vendor isolation, stock neutrality and disclosure of private comments.

## Steps
- [ ] In packages/server/src/modules/BillPayments/monthly, test calculation and allocation with integer cents. Run Jest monthly tests red then green. Verify a $5,446.59 invoice total less $32.25 delivery credits, $139.20 memo and $105.50 discount gives $5,169.64. Cover excessive or duplicate credits and cent rounding.
- [ ] Add additive tenant migration and authenticated monthly endpoints for settings, dashboard, drafts, review, confirmation and history. Test stale state, duplicate checks, authorization and cross-vendor inputs. Lock selected balances and post atomically. Verify rollback and immutable history.
- [ ] Wire the webapp purchase route and vendor settings. Test switching vendors, drafts, original attachments, credits, discount and review. Add print CSS and verify paid and draft remittances omit private fields.
- [ ] Run server tests, build and migration checks, webapp checks and browser flows. Recheck latest staging revision. Verify staging with isolated synthetic data and preserve existing records. No production or manual sync.
