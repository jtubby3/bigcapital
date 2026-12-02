import {
  analyzePages,
  mergePaddleRecovery,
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
