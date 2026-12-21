# Packing-slip Correction Memory Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remember explicit reviewed customer/address wording corrections and explain exact review conflicts.

**Architecture:** Keep raw scans and invoice records unchanged. A tenant-scoped correction store supplies optional context to the existing pure matcher, and confirmation persists chosen source-derived corrections in its existing transaction. Existing review controls display precise reasons and offer memory selection/forgetting.

**Tech Stack:** NestJS, Knex/MariaDB, TypeScript, React/Blueprint, Jest and existing UI interaction checks.

**Spec:** `docs/superpowers/specs/2026-12-20-packing-slip-correction-memory-design.md`

## Global Constraints

- Staging only; production and nightly sync remain untouched.
- No dependencies, model training, external document transfer, or automatic learning from bulk attachment.
- Store snake_case columns; use existing tenant connection and API case conversion.
- Preserve raw OCR confidence, PDF bytes, matching guards, permissions, versions and invoice fingerprints.
- Remember customer/address wording only; numeric/address changes and invoice-number rewrites remain review cases.

## Review Focus

- A known other customer or a changed street/ZIP cannot be hidden by a learned label: matcher negative tests.
- Two active corrections for the same observed wording must not arbitrarily choose a customer: ambiguity test.
- A correction revoked between preview and attachment must not survive cache/transaction revalidation: service test.
- A failed/duplicate/bulk confirmation must not create memory: confirmation transaction tests.
- Changing invoice selection during review must clear stale selected corrections: UI interaction test.

### Task 1: Source-derived corrections and precise explanations

**Files:** `packingSlipMatching.ts`, `packingSlip.types.ts`, new `packingSlipCorrections.ts` and corresponding specs under `packages/server/src/modules/PackingSlips/`.

- [ ] Add failing pure tests for source-derived customer/address correction options, numeric preservation, changed snapshots, ambiguous/known aliases, independent support and unchanged confidence.
- [ ] Implement typed correction inputs/records and optional matcher context. Apply to extracted candidate evidence only, preserving raw source and normal matching guards.
- [ ] Add failing tests for exact customer/address/reference/date/item/unit/quantity conflict text and low-number confidence text.
- [ ] Implement precise reasons and surface exact candidate conflicts on the row; run focused matcher/Paddle tests.
- [ ] Commit the independently tested matcher behavior.

### Task 2: Tenant persistence and confirmation lifecycle

**Files:** new tenant migration `20261220160000_create_packing_slip_corrections.ts`, new `PackingSlipCorrections.service.ts` and spec, existing service/module/controller/DTO/spec files.

- [ ] Test and implement tenant-scoped list/load/remember/revoke methods with source slip audit, snapshot checks, unique active identity and idempotent forgetting.
- [ ] Add correction-options and memory list/forget routes with existing access checks, bounded DTO selections and server-side option validation.
- [ ] Thread memory through ordinary scan/review and current-row matching/cache, excluding scan-only/prepared snapshots.
- [ ] Test and implement explicit successful manual learning in the attachment transaction; revoke on detach/replacement. Verify failed/duplicate/bulk paths do not learn.
- [ ] Run full server suite and build before any migration; commit.

### Task 3: Review and memory controls

**Files:** `PackingSlipsPage.tsx`, `usePackingSlips.ts`, SCSS only if existing styles are insufficient, `PackingSlipsPage.selfcheck.cjs` under the existing webapp PackingSlips directory.

- [ ] Add failing interaction checks for opt-in source corrections, invoice-change reset, disabled/loading/error states, confirmation payload and Forget.
- [ ] Add correction options to the selected invoice review and a memory management dialog. Keep current attachment confirmation workflow.
- [ ] Run frontend typecheck and relevant interaction checks; verify API case conversion and invalidate memory/scan query results after writes.
- [ ] Commit UI changes.

### Task 4: Staging release and verification

- [ ] Inspect current staging commit and preserve concurrent work before final CI. Run credential scan, required local checks and trusted push CI for the final SHA.
- [ ] Confirm all CI jobs and both image revisions/digests; deploy through the existing guarded helper with backup and staging-only migrations.
- [ ] Run synthetic source-derived learning/replay/forget/revocation checks inside staging; clean synthetic records, prove real attachment and invoice tables unchanged.
- [ ] Recheck batch 18 using the deployed matcher without attachment; save receipt and report observable results/limitations.
