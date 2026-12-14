const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const file = `${__dirname}/customerAttachmentKeys.ts`;
const compiled = ts.transpileModule(
  fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '',
  { compilerOptions: { module: ts.ModuleKind.CommonJS } },
).outputText;
const helpers = { exports: {} };
new Function('exports', 'require', 'module', compiled)(
  helpers.exports,
  require,
  helpers,
);
const { customerAttachmentKeys } = helpers.exports;
assert.equal(typeof customerAttachmentKeys, 'function');
const existing = { key: 'saved-file', loading: false };
const pending = { key: 'temporary-upload', loading: true };
assert.deepEqual(
  customerAttachmentKeys(['saved-file', 'unavailable-file'], [existing], [pending, existing]),
  ['unavailable-file', 'saved-file'],
  'Pending upload keys never reach the customer payload; unavailable saved files remain linked',
);
assert.deepEqual(
  customerAttachmentKeys(['saved-file'], [pending, existing], [existing]),
  ['saved-file'],
  'A failed upload can disappear without removing saved documents',
);
assert.deepEqual(
  customerAttachmentKeys(['saved-file'], [pending, existing], [{ key: 'uploaded-file' }, existing]),
  ['uploaded-file', 'saved-file'],
  'Successful upload replaces its temporary key with the persisted server key',
);
assert.deepEqual(
  customerAttachmentKeys(['saved-file', 'unavailable-file'], [existing], []),
  ['unavailable-file'],
  'Removing a visible file preserves files whose metadata could not load',
);
console.log('Customer attachment keys: pending, success, failure and removal pass.');
