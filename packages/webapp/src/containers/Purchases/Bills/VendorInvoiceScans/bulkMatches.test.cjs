const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const source = fs.readFileSync(path.join(__dirname, 'bulkMatches.ts'), 'utf8');
const helpers = {};
new Function(
  'exports',
  'require',
  ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  }).outputText,
)(helpers, require);
const { bulkMatches } = helpers;
const line = {
  item_id: 7,
  code: 'ABC',
  billing_unit: 'CS',
  pack: '12',
  cases_per_unit: '1',
  confirmed: false,
  remember: false,
};
const review = (...lines) => ({ vendor_id: 3, lines });

test('confirm and remember eligible products and preserve saved confirmations on undo', () => {
  const saved = review(
    line,
    { ...line, confirmed: true, code: '2' },
    { ...line, removed: true },
    { ...line, item_id: null },
  );
  const all = bulkMatches(saved, saved).confirm(true);
  assert.deepEqual(
    all.map((x) => x.confirmed),
    [true, true, false, false],
  );
  assert.equal(all[1], saved.lines[1]);
  assert.equal(all[2], saved.lines[2]);
  assert.equal(all[3], saved.lines[3]);
  assert.equal(all[0].remember, true);
  const pending = bulkMatches(review(...all), saved).remember(true);
  assert.deepEqual(
    pending.map((x) => x.remember),
    [true, true, false, false],
  );
  const undone = bulkMatches(review(...pending), saved).confirm(false);
  assert.deepEqual(
    undone.map((x) => x.confirmed),
    [false, true, false, false],
  );
  assert.equal(undone[0].remember, false);
  assert.equal(line.confirmed, false);
});

test('remember only confirmed, unambiguous vendor codes with valid details', () => {
  const ok = { ...line, confirmed: true };
  const saved = review(
    ok,
    { ...ok, code: ' ABC ', item_id: 9 },
    { ...ok, code: 'Z' },
    { ...ok, code: 'Z', billing_unit: 'cs' },
    { ...ok, code: ' ' },
    { ...ok, code: 'NO', billing_unit: '' },
    { ...ok, code: 'BAD', cases_per_unit: '-2' },
    { ...ok, code: 'W', cases_per_unit: '' },
    { ...ok, code: 'A', confirmed: false },
    { ...ok, code: 'Z', pack: '9', removed: true },
  );
  const marked = bulkMatches(saved, saved).remember(true);
  assert.deepEqual(
    marked.map((x) => x.remember),
    [false, false, true, true, false, false, false, true, false, false],
  );
  assert.equal(marked[7].cases_per_unit, '');
  assert.deepEqual(
    bulkMatches(review(...marked), saved)
      .remember(false)
      .map((l) => l.remember),
    saved.lines.map((l) => l.remember),
  );
  assert.deepEqual(
    bulkMatches({ ...saved, vendor_id: null }, saved).remember(true),
    saved.lines,
  );
  for (const change of [
    { pack: '24' },
    { billing_unit: 'EA' },
    { cases_per_unit: '2' },
  ]) {
    const conflict = review(ok, { ...ok, ...change });
    assert.deepEqual(
      bulkMatches(conflict, conflict).remember(true),
      conflict.lines,
    );
  }
});
test('undo restores untouched verified rows without overwriting draft changes', () => {
  const { remember, ...withoutFlag } = line;
  const saved = review(withoutFlag, { ...line, code: 'edited' });
  const draft = review(saved.lines[0], { ...saved.lines[1], shipped: '9' });
  const checked = bulkMatches(draft, saved).confirm(true);
  const undone = bulkMatches(review(...checked), saved).confirm(false);
  assert.equal(undone[0], saved.lines[0]);
  assert.equal(undone[1].shipped, '9');
});
test('saved mappings remain checked without resubmission and edits invalidate them', () => {
  const a = { ...line, confirmed: true };
  const b = { ...a, code: 'B' };
  const saved = review(a, b);
  const partial = bulkMatches(saved, saved, [0]);
  assert.equal(partial.remembered, 1);
  assert.equal(partial.pending, 0);
  assert.deepEqual(
    partial.remember(true).map((x) => x.remember),
    [false, true],
  );
  const all = bulkMatches(saved, saved, [0, 1]);
  assert.equal(all.remembered, 2);
  assert.deepEqual(all.remember(true), saved.lines);
  assert.deepEqual(all.remember(false), saved.lines);
  for (const change of [
    { code: 'x' },
    { item_id: 4 },
    { billing_unit: 'EA' },
    { pack: '20' },
    { cases_per_unit: '2' },
    { removed: true },
  ]) {
    assert.equal(
      bulkMatches(review({ ...a, ...change }, b), saved, [0, 1]).remembered,
      1,
    );
  }
  assert.equal(
    bulkMatches({ ...saved, vendor_id: 8 }, saved, [0, 1]).remembered,
    0,
  );
  assert.equal(
    bulkMatches(review({ ...a, shipped: '5' }, b), saved, [0, 1]).remembered,
    2,
  );
});
test('an edit creating a conflict disarms earlier remember flags, including individual selections', () => {
  const pending = { ...line, confirmed: true, remember: true };
  const other = { ...line, item_id: 9, confirmed: false };
  const saved = review(pending, other);
  const bulk = bulkMatches(saved, saved);
  assert.equal(bulk.canRemember(pending), false);
  assert.equal(bulk.linesForSave[0].remember, false);
  assert.equal(bulk.remember(true)[0].remember, false);
  const removed = review(pending, { ...other, removed: true });
  assert.equal(bulkMatches(removed, removed).linesForSave[0].remember, true);
});

test('a blank cannot replace a stored case factor but new identity-only matches still work', () => {
  const saved = review({ ...line, confirmed: true });
  const cleared = { ...line, confirmed: true, cases_per_unit: '' };
  const current = review(cleared);
  assert.equal(bulkMatches(current, saved, [0]).canRemember(cleared), false);
  assert.equal(
    bulkMatches(current, saved, [0]).remember(true)[0].remember,
    false,
  );
  assert.equal(bulkMatches(current, saved, []).canRemember(cleared), true);
});

test('a refresh can change saved status without changing the scan version', () => {
  const saved = review({ ...line, confirmed: true });
  const latest = { version: 3, review: saved, remembered_line_indexes: [] };
  const previous = { ...latest, remembered_line_indexes: [0] };
  assert.deepEqual(helpers.currentRememberedIndexes(latest, previous), []);
  assert.deepEqual(helpers.currentRememberedIndexes(previous, latest), [0]);
  assert.deepEqual(
    helpers.currentRememberedIndexes({ ...latest, version: 4 }, previous),
    [0],
  );
});

test('manual selection and confirmation remember a new link when saved', () => {
  const original = { ...line, item_id: null, cases_per_unit: '' };
  const picked = helpers.assignProduct(original, { id: 12, name: 'Lids' });
  assert.equal(picked.confirmed, true);
  const bulk = bulkMatches(review(picked), review(original));
  assert.equal(bulk.pending, 1);
  assert.equal(bulk.linesForSave[0].remember, true);
  assert.equal(bulk.linesForSave[0].cases_per_unit, '');
  const override = helpers.assignProduct(line, { id: 11, name: 'Cups' });
  assert.equal(override.cases_per_unit, '');
  assert.equal(override.remember, true);
  assert.equal(
    helpers.assignProduct(line, { id: line.item_id, name: 'Cups' }),
    line,
  );
});

test('bulk confirmation remembers new decisions only and respects one-time exceptions', () => {
  const previous = { ...line, confirmed: true, code: 'OLD' };
  const once = { ...line, code: 'ONCE', one_time: true };
  const saved = review(line, previous, once);
  const confirmed = bulkMatches(saved, saved).confirm(true);
  assert.equal(confirmed[0].remember, true);
  assert.equal(confirmed[1], previous);
  assert.equal(confirmed[2].remember, false);
  const optedOut = bulkMatches(review(...confirmed), saved).remember(false);
  assert.equal(optedOut[0].one_time, true);
  const optedIn = bulkMatches(review(...optedOut), saved).remember(true);
  assert.equal(optedIn[0].remember, true);
  assert.ok(!optedIn[0].one_time);
});
