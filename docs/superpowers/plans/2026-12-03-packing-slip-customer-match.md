# Packing-slip customer match implementation plan

> **For agentic workers:** Use superpowers:executing-plans for this focused change.

**Goal:** Accept exact invoice number plus customer name while holding actual conflicting details for review.
**Architecture:** Keep conservative fallback assessment; distinguish readable contradictions from missing or low-confidence optional details for the number/customer route. Update the shared matcher, covering every consumer.
**Tech Stack:** TypeScript, Jest, existing NestJS service. No new dependencies.
**Spec:** ../specs/2026-12-03-packing-slip-customer-match-design.md

## Global Constraints
- Preserve explicit attachment confirmation, unique invoice identity, finalized invoices, page boundaries and conservative fallback routes.
- No production deployment or accounting-data mutations.

## Task 1: Number/customer matching
- [x] Add failing tests for confident matching number/name with uncertain address, reference, date and item text; missing saved optional fields; shared customer names; clear conflicts. Keep low-confidence core identity and duplicate numbers in review.
- [x] Run matcher tests and confirm intended new cases fail.
- [x] Separate actual contradiction assessment from optional uncertainty and accept this route before conservative assessment. Add a clear successful reason.
- [x] Update earlier strict-uncertainty assertions to the requested behavior; run matcher, Paddle and service tests, full server tests and credential check.
- [x] Replay the saved staging batch read-only; record verified/held results, commit the focused changes, and review.

## Task 2: Staging validation
- [ ] Push the isolated codex branch, require successful Fork CI and commit-addressed server/webapp images.
- [ ] Deploy the pinned images using existing staging guards/checkpoint. Check stage health and production stability.
- [ ] Recheck batch 18 and confirm changed suggestions without attaching any PDFs.

## Review Focus
- Missing/uncertain values must not become conflicts; confidently contradictory values must not be ignored.
- Number/name route must agree across scan, refresh, confirmation and duplicate/page guards.
