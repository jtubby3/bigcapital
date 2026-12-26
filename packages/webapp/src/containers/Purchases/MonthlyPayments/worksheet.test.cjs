const assert = require('node:assert/strict');
const ts = require('typescript');
const fs = require('node:fs');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const src = fs.readFileSync(__dirname + '/worksheet.tsx', 'utf8');
const out = {};
new Function(
  'require',
  'exports',
  ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2020,
    },
  }).outputText,
)(require, out);
const draft = {
  cod: true,
  rate: 200,
  reference: 'CHK-411',
  date: '2026-08-31',
  method: 'check',
  rows: [
    ['INV-100', 165135, 1075],
    ['INV-101', 168879, 1075],
    ['INV-102', 210645, 1075],
    ['CM-200', 13920, 13920],
  ].map(([number, due, credit], i) => ({
    number,
    due,
    credit,
    kind: i === 3 ? 'memo' : 'bill',
    id: i + 1,
    selected: true,
    comment: 'Private remark',
  })),
};
assert.deepEqual(out.totals(draft), {
  gross: 544659,
  delivery: 3225,
  memos: 13920,
  balance: 527514,
  discount: 10550,
  net: 516964,
  bills: 3,
  invalid: false,
});
const print = (paid = false) =>
  renderToStaticMarkup(
    React.createElement(out.Remittance, {
      draft,
      paid,
      company: 'Sample Distributor',
      vendor: 'Sample Supplier',
      currency: 'USD',
      month: '2026-08',
    }),
  );
for (const str of [
  'INV-100',
  'CM-200',
  '5,169.64',
  '105.50',
  'CHK-411',
  'Sample Distributor',
])
  assert.ok(print().includes(str), str);
assert.ok(!print().includes('Private remark'));
assert.match(print(), />DRAFT</);
assert.doesNotMatch(print(true), /DRAFT/);
assert.ok(print(true).includes('5,169.64'));
draft.rows[3].selected = false;
assert.equal(out.totals(draft).net, 530605);
assert.ok(!print().includes('CM-200'));
draft.rows[1].credit = 999999;
assert.ok(out.totals(draft).invalid);
console.log('Worksheet calculations, selections and remittance privacy passed');
const css = fs.readFileSync(__dirname + '/monthly.scss', 'utf8');
assert.match(
  css,
  /@media print[^]*?\.mp-panel\s*\{\s*display: none !important/,
);
const original = { ...draft.rows[0], credit: 1075 };
const blocked = { ...original, fractional: true, selected: false };
assert.equal(out.selectLine(blocked, true, blocked).selected, false);
const bad = { ...original, credit: NaN, comment: 'Keep comment' };
assert.deepEqual(out.selectLine(bad, false, original), {
  ...original,
  selected: false,
  comment: 'Keep comment',
});
assert.equal(
  out.selectLine({ ...original, credit: 0 }, false, original).credit,
  0,
);
assert.match(
  css,
  /\.mp-proof\s*\{\s*position: fixed;\s*inset: var\(--environment-banner-height, 0px\) 0 0;/,
);
