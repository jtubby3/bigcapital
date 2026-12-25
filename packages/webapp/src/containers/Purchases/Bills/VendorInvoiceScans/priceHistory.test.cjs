const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { test } = require('node:test');
const src = path.resolve(__dirname, '../../../..');
const React = require('react');
const ts = require('typescript');
const rq = require('@tanstack/react-query');
const { renderToStaticMarkup } = require('react-dom/server');
const key = ['vendor-invoice-scans', 'qa'];
const scan = { id: 42, status: 'review', review: { lines: [] } };
const client = new rq.QueryClient({
  defaultOptions: { queries: { staleTime: 30000 } },
});
let review,
  serverStatus = 'review';
const fake = {
  '@blueprintjs/core': new Proxy({}, { get: () => () => null }),
  'react-router-dom': {
    useHistory: () => ({}),
    useLocation: () => ({ search: '?scan=42' }),
  },
  '@/constants/abilityOption': { AbilitySubject: {}, BillAction: {} },
  '@/constants/drawers': { DRAWERS: {} },
  '@/hooks/state': { useAuthOrganizationId: () => 'qa' },
  '@/hooks/utils': { useAbilityContext: () => ({ can: () => true }) },
  '@/containers/Drawer/withDrawerActions': { withDrawerActions: (f) => f },
  '@/containers/Drawers/BillDrawer': { index: () => null },
  './VendorScanReview': {
    VendorScanReview: (props) => {
      review = props;
      return null;
    },
  },
  './VendorScanSource': {},
  './useVendorInvoiceScans': {
    scanError: (e) => e.message,
    useVendorScanApi: () => ({
      key,
      http: { get: async () => ({ data: { ...scan, status: serverStatus } }) },
    }),
  },
  './VendorInvoiceScans.module.scss': {},
  '@bigcapital/sdk-ts': {},
  '../../useRequest': { useApiFetcher: () => ({}) },
};
function load(file) {
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const out = {};
  const resolve = (name) => {
    if (Object.hasOwn(fake, name)) return fake[name];
    if (name.startsWith('@/'))
      return load(path.join(src, name.slice(2) + '.ts'));
    if (name.startsWith('.'))
      return load(path.resolve(path.dirname(file), name + '.ts'));
    return require(name);
  };
  new Function('require', 'exports', code)(resolve, out);
  return out;
}
const { VendorInvoiceScansPage } = load(
  path.join(
    src,
    'containers/Purchases/Bills/VendorInvoiceScans/VendorInvoiceScansPage.tsx',
  ),
);
const affected = [
  ['ITEM', 9, 'price-history', 6],
  ['ITEM', 9, 'price-history', 5],
  ['ITEM', 9, 'price-history', 8],
  ['ITEM', 9],
  ['ITEMS', { page: 1 }],
  ['BILLS', {}],
];
const unrelated = ['CUSTOMERS', {}];
function seed() {
  for (const queryKey of [...affected, unrelated])
    client.setQueryData(queryKey, { version: 1 });
  client.setQueryData([...key, 'scan', 42], scan);
  renderToStaticMarkup(
    React.createElement(
      rq.QueryClientProvider,
      { client },
      React.createElement(VendorInvoiceScansPage),
    ),
  );
  assert.ok(review);
}
test('scanned bills refresh item prices and every history count, including after a lost response', async (t) => {
  t.after(() => client.clear());
  seed();
  review.onChange({ ...scan, version: 2 });
  for (const queryKey of affected)
    assert.equal(
      client.getQueryState(queryKey).isInvalidated,
      false,
      'draft save',
    );
  review.onChange({ ...scan, status: 'posted', bill_id: 17 });
  for (const queryKey of affected)
    assert.equal(
      client.getQueryState(queryKey).isInvalidated,
      true,
      JSON.stringify(queryKey) + ' not refreshed on post',
    );
  assert.equal(client.getQueryState(unrelated).isInvalidated, false);
  seed();
  serverStatus = 'posted';
  await review.run(async () => {
    throw new Error('response lost after posting');
  });
  await new Promise((resolve) => setImmediate(resolve));
  for (const queryKey of affected)
    assert.equal(
      client.getQueryState(queryKey).isInvalidated,
      true,
      JSON.stringify(queryKey) + ' not refreshed on recovery',
    );
});
