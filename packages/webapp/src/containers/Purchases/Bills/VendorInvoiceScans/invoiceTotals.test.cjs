const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const source = fs.readFileSync(
  path.join(__dirname, 'invoiceTotals.ts'),
  'utf8',
);
const totals = {};
new Function(
  'exports',
  ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  }).outputText,
)(totals);
test('the editable amount excludes only delivery and round trips exactly', () => {
  for (const [full, fee, before] of [
    ['171.15', '10.75', '160.40'],
    ['0.30', '0.20', '0.10'],
    ['10.00', '0', '10.00'],
    ['2.00', '', '2.00'],
    ['3.90', '3.90', '0.00'],
    ['7.00', '0.1000', '6.90'],
  ]) {
    assert.equal(totals.adjustShipping(full, fee, 'exclude'), before);
    assert.equal(totals.adjustShipping(before, fee, 'include'), full);
  }
});
test('missing amounts stay empty and invalid amounts never round into a bill', () => {
  assert.equal(totals.adjustShipping('', '5.00', 'exclude'), '');
  assert.equal(totals.adjustShipping('', '5.00', 'include'), '');
  assert.equal(totals.adjustShipping('3', '5', 'exclude'), null);
  for (const invalid of ['1.001', '-2', '1e2', 'abc', '100000000']) {
    assert.equal(totals.adjustShipping(invalid, '1', 'include'), null);
    assert.equal(totals.adjustShipping('10', invalid, 'include'), null);
  }
  assert.equal(totals.adjustShipping('99999999.99', '0.01', 'include'), null);
});
