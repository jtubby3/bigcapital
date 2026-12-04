const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
function component(file, name, environment) {
  const parsed = ts.createSourceFile(
    file,
    fs.readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const node = parsed.statements.find(
    (entry) => ts.isFunctionDeclaration(entry) && entry.name?.text === name,
  );
  const compiled = ts.transpileModule(
    node.getText(parsed).replace(/^export\s+/, ''),
    {
      compilerOptions: { jsx: ts.JsxEmit.React },
    },
  ).outputText;
  return new Function(
    'React',
    ...Object.keys(environment),
    `${compiled}; return ${name};`,
  )(React, ...Object.values(environment));
}
const table = component(
  path.resolve(__dirname, '../../../Entries/ItemsEntriesTable.tsx'),
  'ItemEntriesTableRoot',
  {
    useItemEntriesTableContext: () => ({
      localValue: [],
      items: [],
      handleChange: () => {},
    }),
    useEditableItemsEntriesColumns: () => [],
    useComposeRowsOnEditTableCell: () => () => [],
    useComposeRowsOnRemoveTableRow: () => () => [],
    useComposeRowsOnNewRow: () => () => [],
    useFetchItemRow: () => ({}),
    useCallback: (fn) => fn,
    DataTableEditable: 'table-editor',
    ItemEntriesQuantityFooter: 'footer',
    classNames: () => 'items',
    CLASSES: {},
  },
);
assert.equal(
  table({ autoFocus: false }).props.payload.autoFocus,
  undefined,
  'Opening an existing invoice must not focus a product dropdown',
);
assert.deepEqual(
  table({ autoFocus: true }).props.payload.autoFocus,
  ['itemId', 0],
  'New invoice keyboard entry keeps its initial focus',
);
assert.deepEqual(
  table({}).props.payload.autoFocus,
  ['itemId', 0],
  'Other item-table callers retain their existing default',
);
for (const isNewMode of [false, true]) {
  const field = component(
    path.join(__dirname, 'InvoiceItemsEntriesEditorField.tsx'),
    'InvoiceItemsEntriesEditorField',
    {
      useInvoiceFormContext: () => ({ items: [], taxRates: [], isNewMode }),
      FastField: 'fast-field',
      ItemsEntriesTable: 'items-table',
      Button: 'button',
      entriesFieldShouldUpdate: () => false,
      defaultInvoiceEntry: {},
      ITEM_TYPE: { SELLABLE: 'sellable' },
      TaxType: { Inclusive: 'inclusive' },
    },
  );
  const fragment = field().props.children({
    form: { values: {}, setFieldValue: () => {} },
    field: { value: [] },
    meta: {},
  });
  const editor = React.Children.toArray(fragment.props.children).find(
    (child) => child.type === 'items-table',
  );
  assert.equal(
    editor.props.autoFocus,
    isNewMode,
    'Invoice edit/create mode controls the shared table focus',
  );
}
console.log(
  'Invoice opening checks passed: existing invoice dropdown stays closed; new invoice and other tables retain initial focus.',
);
