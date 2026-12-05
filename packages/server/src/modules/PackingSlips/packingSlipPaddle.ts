import {
  analyzePages,
  applyInvoiceNumberPass,
  mergePaddleRecovery,
  planInvoiceNumberPass,
  planPaddleRecovery,
} from './packingSlipMatching';
import {
  InvoiceCandidate,
  PaddleHeaderRead,
  PaddleRegion,
  ScanPage,
  SlipProposal,
} from './packingSlip.types';

type ReadHeader = (
  page: number,
  regions: PaddleRegion[],
) => Promise<PaddleHeaderRead | undefined>;

/** A recovered match is separate from the primary OCR and is never auto-attached. */
export async function addPaddleSuggestions(
  pages: ScanPage[],
  invoices: InvoiceCandidate[],
  proposals: SlipProposal[],
  pending: Set<number>,
  read: ReadHeader,
): Promise<SlipProposal[]> {
  const reviewPages = new Map(pages.map((page) => [page.page, page]));
  const results = [...proposals];
  for (const [index, proposal] of proposals.entries()) {
    if (
      proposal.result.verified ||
      proposal.pages.length !== 1 ||
      !pending.has(proposal.pages[0])
    )
      continue;
    const page = reviewPages.get(proposal.pages[0]);
    if (!page) continue;
    const plan = planPaddleRecovery(page, invoices);
    if (!plan) continue;
    const reread = await read(page.page, plan.regions).catch(() => undefined);
    if (!reread) continue;
    const merged = mergePaddleRecovery(page, plan, reread);
    if (!merged) continue;
    const rereadFile = analyzePages(
      pages.map((source) => (source.page === page.page ? merged : source)),
      invoices,
    );
    const updated = rereadFile.find(
      (p) => p.pages.length === 1 && p.pages[0] === page.page,
    )?.result;
    if (
      !updated?.verified ||
      updated.route !== 'invoice-number' ||
      updated.invoiceId !== plan.invoiceId
    )
      continue;
    results[index] = {
      ...proposal,
      result: {
        ...updated,
        paddleSuggestion: true,
        reasons: [
          'Local PaddleOCR reread the invoice number and delivery block. Confirm the match before attaching.',
          ...updated.reasons,
        ],
      },
    };
  }
  return results;
}

export async function verifyScanOnlyMatches(
  pages: ScanPage[],
  invoices: InvoiceCandidate[],
  proposals: SlipProposal[],
  read: ReadHeader,
): Promise<SlipProposal[]> {
  const originals = new Map(pages.map((page) => [page.page, page]));
  const revised = new Map<number, ScanPage>();
  const confirmed = new Map<number, number>();
  for (const proposal of proposals) {
    if (proposal.result.verified || proposal.pages.length !== 1) continue;
    const page = originals.get(proposal.pages[0]);
    if (!page) continue;
    const plan = planInvoiceNumberPass(page, invoices);
    if (!plan) continue;
    const reread = await read(page.page, plan.regions).catch(() => undefined);
    const updated = reread && applyInvoiceNumberPass(page, plan, reread);
    if (!updated) continue;
    revised.set(page.page, updated);
    confirmed.set(page.page, plan.invoiceId);
  }
  if (!confirmed.size) return proposals;
  const verified = new Map(
    analyzePages(
      pages.map((page) => revised.get(page.page) || page),
      invoices,
      confirmed,
    )
      .filter(
        (proposal) =>
          proposal.pages.length === 1 &&
          proposal.result.verified &&
          proposal.result.route === 'invoice-number' &&
          proposal.result.invoiceId === confirmed.get(proposal.pages[0]),
      )
      .map((proposal) => [proposal.pages[0], proposal.result]),
  );
  return proposals.map((proposal) => {
    const result =
      proposal.pages.length === 1 && verified.get(proposal.pages[0]);
    return result ? { ...proposal, result } : proposal;
  });
}
