const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const React = require('react');

// Exercise the real dialog and click handlers without a browser or network.
const source = ts.createSourceFile(
  'PackingSlipsPage.tsx',
  fs.readFileSync(`${__dirname}/PackingSlipsPage.tsx`, 'utf8'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const dialog = source.statements.find(
  (node) =>
    ts.isFunctionDeclaration(node) && node.name?.text === 'InvoiceReview',
);
const compiled = ts.transpileModule(dialog.getText(source), {
  compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2020 },
}).outputText;
const invoice = {
  id: 42,
  invoiceNo: '17',
  customerName: 'Example Customer',
  fingerprint: 'current-invoice-fingerprint',
  eligible: true,
  entries: [],
};
const slip = {
  id: 7,
  version: 3,
  pages: [7],
  fileId: 1,
  evidence: {
    candidates: [{ ...invoice, invoiceId: invoice.id, reasons: [] }],
    reasons: [],
    route: 'review',
  },
};
function mount(query = {}, props = {}) {
  const state = [];
  const posts = [];
  const queries = [];
  let cursor = 0;
  const environment = {
    React,
    useState: (initial) => {
      const index = cursor++;
      if (!(index in state)) state[index] = initial;
      return [
        state[index],
        (value) => {
          state[index] = value;
        },
      ];
    },
    useEffect: () => {},
    usePackingSlipApi: () => ({
      queryKey: ['tenant'],
      post: async (...args) => {
        posts.push(args);
        return { status: 'attached' };
      },
    }),
    useRefreshPackingSlips: () => async () => {},
    useQuery: (options) => {
      queries.push(options);
      return options.queryKey.includes('candidate')
        ? {
            data: invoice,
            isFetchedAfterMount: true,
            isFetching: false,
            isError: false,
            ...query,
          }
        : {
            data: Array.from({ length: 50 }, (_, id) => ({
              ...invoice,
              id: id + 100,
            })),
          };
    },
    styles: {},
    Intent: {},
    packingSlipError: () => 'Could not load invoice',
    Dialog: 'dialog',
    Button: 'button',
    Callout: 'callout',
    SourcePage: 'source-page',
    Evidence: 'evidence',
    CorrectionChoices: 'correction-choices',
    InputGroup: 'input',
    Spinner: 'spinner',
  };
  const component = new Function(
    ...Object.keys(environment),
    `${compiled}; return InvoiceReview;`,
  )(...Object.values(environment));
  const render = () => {
    cursor = 0;
    return component({
      slip,
      suggestedInvoiceId: 42,
      canConfirm: true,
      onClose: () => {},
      ...props,
    });
  };
  return { render, posts, queries };
}
function nodes(element) {
  if (!React.isValidElement(element)) return [];
  return [
    element,
    ...React.Children.toArray(element.props.children).flatMap(nodes),
  ];
}
const confirm = (tree) =>
  nodes(tree).find(
    (node) =>
      node.type === 'button' &&
      node.props.children === 'Confirm invoice attachment',
  );

(async () => {
  const fresh = mount();
  assert.equal(
    confirm(fresh.render()).props.disabled,
    false,
    'Exact-ID invoice is selected even when absent from 50 substring results',
  );
  const request = fresh.queries.find((query) =>
    query.queryKey.includes('candidate'),
  );
  assert.equal(request.staleTime, 0);
  assert.equal(request.refetchOnMount, 'always');
  await confirm(fresh.render()).props.onClick();
  assert.deepEqual(
    fresh.posts,
    [
      [
        '/slips/7/confirm',
        { invoiceId: 42, version: 3, invoiceFingerprint: invoice.fingerprint },
      ],
    ],
    'Review shortcut uses explicit manual confirmation with current fingerprint',
  );

  const learning = mount();
  const choices = nodes(learning.render()).find(
    (node) => node.type === 'correction-choices',
  );
  assert.ok(choices, 'Manual review offers explicit correction choices');
  choices.props.onChange(['customer:EXAMPLE CUST0MER']);
  await confirm(learning.render()).props.onClick();
  assert.deepEqual(learning.posts[0][1].rememberCorrections, [
    'customer:EXAMPLE CUST0MER',
  ]);
  const changedLearning = mount();
  nodes(changedLearning.render())
    .find((node) => node.type === 'correction-choices')
    .props.onChange(['customer:OLD']);
  nodes(changedLearning.render())
    .find((node) => node.type === 'input')
    .props.onChange({ target: { value: 'different invoice' } });
  assert.equal(confirm(changedLearning.render()).props.disabled, true);

  for (const query of [
    { isFetchedAfterMount: false },
    { isFetching: true },
    { isError: true },
    { data: undefined },
    { data: { ...invoice, eligible: false } },
  ])
    assert.equal(
      confirm(mount(query).render()).props.disabled,
      true,
      'Cached, loading, failed, missing and draft suggestions cannot be confirmed',
    );

  const editing = mount();
  const input = nodes(editing.render()).find((node) => node.type === 'input');
  assert.equal(input.props.value, '17');
  input.props.onChange({ target: { value: 'different invoice' } });
  assert.equal(
    confirm(editing.render()).props.disabled,
    true,
    'Editing clears the preselection',
  );
  assert.equal(
    confirm(mount({}, { canConfirm: false }).render()),
    undefined,
    'Read-only dialog cannot confirm',
  );

  let attach;
  const visit = (node) => {
    if (
      ts.isJsxElement(node) &&
      node.openingElement.tagName.getText(source) === 'Button' &&
      node.getText(source).includes('Attach to invoice #')
    )
      attach = node;
    ts.forEachChild(node, visit);
  };
  visit(source);
  const buttonCode = ts.transpileModule(
    `const button = (${attach.getText(source)});`,
    {
      compilerOptions: {
        jsx: ts.JsxEmit.React,
        target: ts.ScriptTarget.ES2020,
      },
    },
  ).outputText;
  const makeButton = new Function(
    'React',
    'Button',
    'Intent',
    'busy',
    'match',
    'run',
    'api',
    'slip',
    'attachmentCandidate',
    'setReview',
    `${buttonCode}; return button;`,
  );
  let opened;
  const shortcut = makeButton(
    React,
    'button',
    {},
    false,
    false,
    () => {
      throw Error('Must not attach before review');
    },
    {},
    slip,
    { invoiceId: 42, invoiceNo: '17' },
    (selection) => {
      opened = selection;
    },
  );
  shortcut.props.onClick();
  assert.deepEqual(opened, { id: 7, suggestedInvoiceId: 42 });
  console.log(
    'Packing-slip UI checks passed: fresh exact-ID selection, review-only confirmation, stale/error/draft guards, selection clearing and suggested attach shortcut.',
  );
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

function pageFunction(name, environment = {}) {
  let found;
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name)
      found = node;
    ts.forEachChild(node, visit);
  };
  visit(source);
  assert.ok(found, `${name} implements verified-only batch attachment`);
  const code = ts.transpileModule(found.getText(source), {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText;
  return new Function(...Object.keys(environment), `${code}; return ${name};`)(
    ...Object.values(environment),
  );
}
(async () => {
  const verifiedInvoiceMatch = pageFunction('verifiedInvoiceMatch');
  const verifiedBatchMatches = pageFunction('verifiedBatchMatches', {
    verifiedInvoiceMatch,
  });
  const base = {
    id: 1,
    fileId: 1,
    pages: [1],
    version: 3,
    status: 'review',
    evidence: {
      verified: true,
      invoiceId: 42,
      candidates: [{ invoiceId: 42, invoiceNo: '17', customerName: 'Example' }],
    },
  };
  const batch = {
    id: 18,
    files: [
      { id: 1, status: 'ready' },
      { id: 2, status: 'processing' },
    ],
    slips: [
      base,
      { ...base, id: 2 },
      { ...base, id: 3, evidence: { ...base.evidence, verified: false } },
      {
        ...base,
        id: 4,
        evidence: { ...base.evidence, paddleSuggestion: true },
      },
      { ...base, id: 5, status: 'attached', invoiceId: 42 },
      { ...base, id: 6, status: 'ignored' },
      { ...base, id: 7, fileId: 2 },
      {
        ...base,
        id: 8,
        existingAttachment: { invoiceId: 42, invoiceNo: '17' },
      },
    ],
  };
  const unchanged = JSON.stringify(batch);
  assert.deepEqual(
    verifiedBatchMatches(batch).map(({ slip }) => slip.id),
    [1, 2],
  );
  assert.deepEqual(verifiedBatchMatches({ ...batch, cancelled: true }), []);
  assert.deepEqual(verifiedBatchMatches({ ...batch, scanOnly: true }), []);
  assert.equal(
    JSON.stringify(batch),
    unchanged,
    'Selecting verified rows must not mutate the batch',
  );
  async function bulk(current, post, canEdit = true) {
    const calls = [],
      errors = [],
      messages = [],
      progress = [];
    const attach = pageFunction('attachAllMatched', {
      current,
      canEdit,
      busy: false,
      verifiedBatchMatches,
      setBulkProgress: (value) => progress.push(value),
      setBulkMessage: (value) => messages.push(value),
      run: async (action) => {
        try {
          await action();
        } catch (error) {
          errors.push(error.message);
        }
      },
      api: {
        post: async (...args) => {
          calls.push(args);
          return post(...args);
        },
      },
      packingSlipError: (error) => error.message,
    });
    await attach();
    return { calls, errors, messages, progress };
  }
  const success = await bulk(batch, async (path) => ({
    status: path.includes('/1/') ? 'attached' : 'duplicate',
  }));
  assert.deepEqual(
    success.calls.map(([path]) => path),
    ['/slips/1/attach-match', '/slips/2/attach-match'],
  );
  assert.deepEqual(success.messages.at(-1), {
    batchId: 18,
    total: 2,
    attached: 1,
    duplicates: 1,
  });
  assert.equal(success.progress.at(-1), undefined);
  const partial = await bulk(
    { ...batch, slips: [base, { ...base, id: 2 }, { ...base, id: 9 }] },
    async (path) => {
      if (path.includes('/2/')) throw Error('Match changed');
      return { status: 'attached' };
    },
  );
  assert.equal(
    partial.calls.length,
    2,
    'Stop safely when a match fails revalidation',
  );
  assert.match(partial.errors[0], /Attached 1 of 3/);
  assert.equal(
    (await bulk(batch, async () => {}, false)).calls.length,
    0,
    'Read-only users cannot bulk attach',
  );
  console.log(
    'Bulk attachment checks passed: verified-only selection, sequential guarded requests, progress, duplicate summary and safe partial failure.',
  );
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
