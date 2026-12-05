const assert = require('node:assert/strict');
const { File } = require('node:buffer');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

let chooseFile;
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
    if (id.endsWith('.scss')) return {};
    if (id === '@/components') return { Box: Container, Group: Container, Stack: Container, Icon: () => null };
    if (id === '@/components/Dropzone/mine-types') return { MIME_TYPES: {} };
    if (id === '@/containers/Import/ImportDropzoneFile') return {
      ImportDropzoneField: (props) => { chooseFile = props.onChange; return null; },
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
  const first = chooseFile(file('first.pdf'));
  const second = chooseFile(file('second.pdf'));
  assert.equal(changes.at(-1).filter((entry) => entry.loading).length, 2,
    'Starting another upload retains the first pending file');
  mutations[1].resolve({ key: 'second-persisted' });
  await second;
  mutations[0].resolve({ key: 'first-persisted' });
  await first;
  assert.deepEqual(changes.at(-1).map((entry) => entry.key),
    ['second-persisted', 'first-persisted', 'saved-document'],
    'Out-of-order uploads retain every persisted attachment');
  const failed = chooseFile(file('failed.pdf'));
  mutations[2].reject(new Error('Upload unavailable'));
  await failed;
  assert.deepEqual(changes.at(-1).map((entry) => entry.key),
    ['second-persisted', 'first-persisted', 'saved-document'],
    'Rejected upload removes only its placeholder and resolves without an unhandled rejection');
  const retry = chooseFile(file('failed.pdf'));
  mutations[3].resolve({ key: 'retry-persisted' });
  await retry;
  assert.equal(changes.at(-1)[0].key, 'retry-persisted', 'Failed files can be chosen again');
  assert.ok(changes.at(-1).every((entry) => !entry.loading));
  console.log('Attachment uploads: concurrency, failure cleanup and retry pass.');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
