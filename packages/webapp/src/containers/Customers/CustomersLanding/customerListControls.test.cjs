const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const { test } = require('node:test');
const src = path.resolve(__dirname, '../../..');

function load(relative, mocks = {}) {
  const filename = path.resolve(src, relative);
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  }).outputText;
  const module = { exports: {} };
  const localRequire = (name) => {
    if (Object.hasOwn(mocks, name)) return mocks[name];
    if (name.startsWith('.')) {
      const relativePath = path.relative(
        src,
        path.resolve(path.dirname(filename), name),
      );
      return load(`${relativePath}.ts`, mocks);
    }
    return require(name);
  };
  new Function('exports', 'require', 'module', compiled)(
    module.exports,
    localRequire,
    module,
  );
  return module.exports;
}

function queryHook(client, hook) {
  let result;
  function Probe() {
    result = hook();
    return null;
  }
  renderToStaticMarkup(
    React.createElement(
      QueryClientProvider,
      { client },
      React.createElement(Probe),
    ),
  );
  return result;
}

const queryMocks = {
  '@bigcapital/sdk-ts': {
    activateContact: async () => {},
    inactivateContact: async () => {},
  },
  '../../state': { useAuthOrganizationId: () => 'test-company' },
  '../../useRequest': { useApiFetcher: () => ({}) },
};

for (const hookName of ['useActivateContact', 'useInactivateContact']) {
  test(`${hookName} invalidates customer, vendor and workspace records after success`, async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity } },
    });
    const affectedKeys = [
      ['CONTACT', 12, 'test-company'],
      ['CONTACTS'],
      ['CUSTOMERS', { page: 1 }],
      ['CUSTOMER', 12],
      ['VENDORS', { page: 1 }],
      ['VENDOR', 12],
      ['customers-workspace', 'test-company', 'summary'],
      ['customers-workspace', 'test-company', 'customers?metric=overdue'],
    ];
    for (const key of [...affectedKeys, ['CUSTOMER', 99]])
      client.setQueryData(key, { active: true });
    const hooks = load('hooks/query/contacts/queries.ts', queryMocks);
    await queryHook(client, hooks[hookName]).mutateAsync(12);
    for (const key of affectedKeys) {
      assert.equal(
        client.getQueryState(key).isInvalidated,
        true,
        `${JSON.stringify(key)} remains stale after contact status changes`,
      );
    }
    assert.equal(client.getQueryState(['CUSTOMER', 99]).isInvalidated, false);
    client.clear();
  });
}

test('Refresh invalidates ordinary customer rows, metric rows and overview totals', () => {
  const client = new QueryClient();
  const keys = [
    ['CUSTOMERS', { page: 1 }],
    ['customers-workspace', 'test-company', 'summary'],
    ['customers-workspace', 'test-company', 'customers?metric=overdue'],
  ];
  keys.forEach((key) => client.setQueryData(key, []));
  const hooks = load('hooks/query/customers/queries.ts', queryMocks);
  queryHook(client, hooks.useRefreshCustomers).refresh();
  keys.forEach((key) =>
    assert.equal(
      client.getQueryState(key).isInvalidated,
      true,
      `${JSON.stringify(key)} must refresh`,
    ),
  );
  client.clear();
});

const bp = new Proxy(
  { Classes: {}, Intent: { DANGER: 'danger' }, Alignment: {} },
  {
    get: (target, key) => target[key] || key,
  },
);
const identity = (component) => component;
const uiMocks = {
  '@blueprintjs/core': bp,
  '@/constants/abilityOption': {
    CustomerAction: {},
    AbilitySubject: {},
    ReportsAction: {},
  },
  '@/constants/dialogs': { DialogsName: { Export: 'export' } },
  '@/containers/Dialog/withDialogActions': { withDialogActions: identity },
  './withCustomers': { withCustomers: () => identity },
  './withCustomersActions': { withCustomersActions: identity },
  'react-router-dom': { useHistory: () => ({ push: () => {} }) },
  '../CustomerTypes/CustomerTypesButton': {
    CustomerTypesButton: 'CustomerTypesButton',
  },
  './CustomersListProvider': {
    useCustomersListContext: () => ({ customersViews: [], fields: [] }),
  },
  '@/hooks/query': { useSaveSettings: () => ({ mutateAsync: async () => {} }) },
  '@/hooks/query/customers': {
    useRefreshCustomers: () => ({ refresh: () => {} }),
  },
  '@/hooks/query/FinancialReports/use-export-pdf': {
    useDownloadExportPdf: () => ({ downloadAsync: () => {} }),
  },
};
const components = Object.fromEntries(
  [
    'Icon',
    'Can',
    'FormattedMessage',
    'DashboardActionViewsList',
    'AdvancedFilterPopover',
    'DashboardFilterButton',
    'DashboardRowsHeightButton',
    'DashboardActionsBar',
  ].map((name) => [name, name]),
);
function find(element, predicate) {
  if (!element || typeof element !== 'object') return;
  if (predicate(element)) return element;
  for (const child of React.Children.toArray(element.props?.children)) {
    const found = find(child, predicate);
    if (found) return found;
  }
}
function actionBar(
  props = {},
  hook = {
    openBulkDeleteDialog: async () => {},
    isValidatingBulkDelete: false,
  },
  mocks = {},
) {
  let tree;
  const notices = [];
  const { CustomersActionsBar } = load(
    'containers/Customers/CustomersLanding/CustomersActionsBar.tsx',
    {
      ...uiMocks,
      ...mocks,
      './hooks/use-bulk-delete-customers-dialog': {
        useBulkDeleteCustomersDialog: () => hook,
      },
      '@/components': {
        ...components,
        AppToaster: { show: (notice) => notices.push(notice) },
      },
    },
  );
  function Probe() {
    tree = CustomersActionsBar({
      customersSelectedRows: [],
      customersFilterConditions: [],
      setCustomersTableState: () => {},
      resetCustomersSelectedRows: () => {},
      ...props,
    });
    return null;
  }
  renderToStaticMarkup(React.createElement(Probe));
  return { tree, notices };
}
for (const control of ['view', 'inactive', 'advanced filter']) {
  test(`${control} resets page before fetching a smaller customer subset`, () => {
    const changes = [];
    const { tree } = actionBar({
      setCustomersTableState: (query) => changes.push(query),
    });
    if (control === 'view')
      find(
        tree,
        (item) => item.type === 'DashboardActionViewsList',
      ).props.onChange({ slug: 'unpaid' });
    if (control === 'inactive')
      find(tree, (item) => item.type === 'Switch').props.onChange({
        target: { checked: true },
      });
    if (control === 'advanced filter')
      find(
        tree,
        (item) => item.type === 'AdvancedFilterPopover',
      ).props.advancedFilterProps.onFilterChange([
        { fieldKey: 'balance', value: 10 },
      ]);
    assert.equal(changes[0].pageIndex, 0);
  });
}
test('Bulk delete waits for validation and reports failed validation', async () => {
  const { tree } = actionBar(
    { customersSelectedRows: [12] },
    { openBulkDeleteDialog: async () => {}, isValidatingBulkDelete: true },
  );
  assert.equal(
    find(
      tree,
      (item) => item.type === 'Button' && item.props.intent === 'danger',
    ).props.disabled,
    true,
  );
  const failed = actionBar(
    { customersSelectedRows: [12] },
    {
      openBulkDeleteDialog: async () => {
        throw new Error('Unavailable');
      },
      isValidatingBulkDelete: false,
    },
  );
  await find(
    failed.tree,
    (item) => item.type === 'Button' && item.props.intent === 'danger',
  ).props.onClick();
  assert.equal(failed.notices.length, 1);
  assert.equal(failed.notices[0].intent, 'danger');
});

test('Customer pagination clears selection and identifies rows by customer ID', () => {
  let tableProps;
  const selected = [];
  const { CustomersTable } = load(
    'containers/Customers/CustomersLanding/CustomersTable.tsx',
    {
      './components': {
        useCustomersTableColumns: () => [],
        ActionsMenu: 'ActionsMenu',
      },
      './CustomersEmptyStatus': { CustomersEmptyStatus: 'Empty' },
      './CustomersListProvider': {
        useCustomersListContext: () => ({
          customers: [{ id: 12 }],
          pagination: { total: 106 },
        }),
      },
      './withCustomers': { withCustomers: () => identity },
      './withCustomersActions': { withCustomersActions: identity },
      '@/containers/Alert/withAlertActions': { withAlertActions: identity },
      '@/containers/Dialog/withDialogActions': { withDialogActions: identity },
      '@/containers/Drawer/withDrawerActions': { withDrawerActions: identity },
      'react-router-dom': uiMocks['react-router-dom'],
      '@/hooks': { useMemorizedColumnsWidths: () => [{}] },
      '@/constants/tables': { TABLES: { CUSTOMER: 'customer' } },
      '@/components': {
        DashboardContentTable: 'div',
        DataTable: (props) => {
          tableProps = props;
          return null;
        },
      },
    },
  );
  renderToStaticMarkup(
    React.createElement(CustomersTable, {
      customersTableState: { pageIndex: 0, pageSize: 20, sortBy: [] },
      customersSelectedRows: [12],
      setCustomersTableState: () => {},
      setCustomersSelectedRows: (ids) => selected.push(ids),
    }),
  );
  assert.equal(
    typeof tableProps.getRowId,
    'function',
    'Customer rows need stable IDs',
  );
  assert.equal(tableProps.getRowId({ id: 12 }, 0), '12');
  assert.equal(tableProps.getRowId({ id: 99 }, 0), '99');
  tableProps.onSelectedRowsChange([{ original: { id: 12 } }]);
  assert.deepEqual(selected, [], 'Unchanged selection must not dispatch a Redux update');
  tableProps.onSelectedRowsChange([{ original: { id: 99 } }]);
  assert.deepEqual(selected, [[99]], 'Changed selection updates the Redux mirror');
  tableProps.onFetchData({ pageIndex: 1, pageSize: 20, sortBy: [] });
  assert.deepEqual(selected, [[99], []]);
  assert.equal(
    tableProps.autoResetSelectedRows,
    true,
    'Refreshing/deleting records must clear stale selections',
  );
});

test('Pagination describes entry ranges rather than page counts', () => {
  const host = ({ children }) => React.createElement('span', null, children);
  const styled = () => () => host;
  const { Pagination } = load('components/Datatable/Pagination.tsx', {
    '@blueprintjs/core': bp,
    '@xstyled/emotion': { x: { div: host } },
    'styled-components': { __esModule: true, default: styled },
    '@/hooks/useDarkMode': { useIsDarkMode: () => false },
    '@/components': { Icon: () => null, FormattedMessage: ({ id }) => id },
    'react-intl-universal': {
      __esModule: true,
      default: {
        get: (_, params) =>
          `${params.currentPage} to ${params.totalPages} of ${params.total}`,
      },
    },
  });
  for (const [total, currentPage, expected] of [
    [106, 1, '1 to 20 of 106'],
    [106, 2, '21 to 40 of 106'],
    [106, 6, '101 to 106 of 106'],
    [0, 1, '0 to 0 of 0'],
  ]) {
    const html = renderToStaticMarkup(
      React.createElement(Pagination, { total, currentPage, size: 20 }),
    );
    assert.ok(html.includes(expected), `Expected entry range ${expected}`);
  }
});

test('Customer row height uses the registered server preference', () => {
  const saved = [];
  const { tree } = actionBar({}, undefined, {
    '@/hooks/query': { useSaveSettings: () => ({ mutateAsync: async (value) => saved.push(value) }) },
  });
  find(tree, (item) => item.type === 'DashboardRowsHeightButton').props.onChange('small');
  assert.deepEqual(saved, [{ options: [{ group: 'customers', key: 'table_size', value: 'small' }] }]);
});

test('PDF preview uses a frame allowed by the staging security policy', () => {
  const { PdfDocumentPreview } = load('components/PdfPreview/index.tsx');
  const html = renderToStaticMarkup(React.createElement(PdfDocumentPreview, {
    url: 'blob:http://staging.example/test', width: 1000, height: 760, isLoading: false,
  }));
  assert.ok(html.includes('<iframe'), 'Staging blocks embedded objects but allows PDF frames');
  assert.ok(!html.includes('<embed'));
});
