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
