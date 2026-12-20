const assert = require('node:assert/strict');
const { File } = require('node:buffer');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

let dropzone;
let upload;
const Container = ({ children }) => React.createElement('div', null, children);
function load(file) {
  const source = process.env.ATTACHMENT_UPLOAD_SOURCE === 'original' && file.endsWith('UploadAttachmentsPopoverContent.tsx')
    ? execFileSync('git', ['show', `HEAD:packages/webapp/src/containers/Attachments/${path.basename(file)}`], { encoding: 'utf8' })
    : fs.readFileSync(file, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const result = { exports: {} };
  const injectedRequire = (id) => {
    if (id.endsWith('.scss') || id.endsWith('.css')) return {};
    if (id === '@/components') return { Box: Container, Group: Container, Stack: Container, Icon: () => null };
    if (id === '@/components/Dropzone/mine-types') return { MIME_TYPES: {} };
    if (id === '@/containers/Import/ImportDropzoneFile') return load(path.resolve(__dirname, '../Import/ImportDropzoneFile.tsx'));
    if (id === '@/components/Dropzone') return {
      Dropzone: (props) => { dropzone = props; return null; },
    };
    if (id === '@/hooks/query/attachments') return { useUploadAttachments: () => ({ mutateAsync: (form) => upload(form) }) };
    if (id === '@/hooks/useUncontrolled') return load(path.resolve(__dirname, '../../hooks/useUncontrolled.ts'));
    if (id === '@/utils/format-bytes') return { formatBytes: String };
    if (id === './AttachmentPreviewDialog') return { AttachmentPreviewDialog: () => null };
    return require(id);
  };
  new Function('exports', 'require', 'module', compiled)(result.exports, injectedRequire, result);
  return result.exports;
}
const { UploadAttachmentsPopoverContent } = load(`${__dirname}/UploadAttachmentsPopoverContent.tsx`);
const saved = { key: 'saved-document', originName: 'saved.pdf', size: 5, mimeType: 'application/pdf' };
const file = (name) => new File(['sample'], name, { type: 'application/pdf' });
const mutations = [];
const changes = [];
upload = (form) => {
  assert.equal(form.get('file').type, 'application/pdf');
  return new Promise((resolve, reject) => mutations.push({ resolve, reject }));
};
renderToStaticMarkup(React.createElement(UploadAttachmentsPopoverContent, {
  value: [saved],
  onChange: (files) => changes.push(files),
}));

(async () => {
  assert.equal(dropzone.maxSize, 25_000_000, 'Accept the advertised 25 MB per attachment');
  const batch = dropzone.onDrop([file('first.pdf'), file('second.pdf')]);
  assert.equal(mutations.length, 2, 'Every accepted file in one selection must upload');
  assert.equal(changes.at(-1).filter((entry) => entry.loading).length, 2,
    'Starting another upload retains the first pending file');
  mutations[1].resolve({ key: 'second-persisted' });
  await Promise.resolve();
  mutations[0].resolve({ key: 'first-persisted' });
  await batch;
  assert.deepEqual(changes.at(-1).map((entry) => entry.key),
    ['second-persisted', 'first-persisted', 'saved-document'],
    'Out-of-order uploads retain every persisted attachment');
  const failed = dropzone.onDrop([file('failed.pdf')]);
  mutations[2].reject(new Error('Upload unavailable'));
  await failed;
  assert.deepEqual(changes.at(-1).map((entry) => entry.key),
    ['second-persisted', 'first-persisted', 'saved-document'],
    'Rejected upload removes only its placeholder and resolves without an unhandled rejection');
  const retry = dropzone.onDrop([file('failed.pdf')]);
  mutations[3].resolve({ key: 'retry-persisted' });
  await retry;
  assert.equal(changes.at(-1)[0].key, 'retry-persisted', 'Failed files can be chosen again');
  assert.ok(changes.at(-1).every((entry) => !entry.loading));
  console.log('Attachment uploads: concurrency, failure cleanup and retry pass.');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
