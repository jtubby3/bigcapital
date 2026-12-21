const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const React = require('react');
const source = ts.createSourceFile(
  'memory.tsx',
  fs.readFileSync(`${__dirname}/PackingSlipCorrectionMemory.tsx`, 'utf8'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const invoice = { id: 42, fingerprint: 'current', eligible: true };
const option = {
  key: 'customer:PRINTED LABEL',
  kind: 'customer',
  observed: 'Printed Label',
  corrected: 'Example Customer',
};
const data = {
  invoiceId: 42,
  invoiceFingerprint: 'current',
  slipVersion: 3,
  options: [option],
};
function nodes(el) {
  return React.isValidElement(el)
    ? [el, ...React.Children.toArray(el.props.children).flatMap(nodes)]
    : [];
}
function text(el) {
  return React.isValidElement(el)
    ? React.Children.toArray(el.props.children).map(text).join(' ')
    : String(el ?? '');
}
function mount(name, query = {}, props = {}, post = async () => ({})) {
  let cursor = 0;
  const states = [],
    posts = [],
    changes = [];
  let refreshed = 0,
    retried = 0;
  const fn = source.statements.find(
    (n) => ts.isFunctionDeclaration(n) && n.name?.text === name,
  );
  const code = ts.transpileModule(
    fn.getText(source).replace(/^export\s+/, ''),
    {
      compilerOptions: {
        jsx: ts.JsxEmit.React,
        target: ts.ScriptTarget.ES2020,
      },
    },
  ).outputText;
  const env = {
    React,
    useState: (initial) => {
      const i = cursor++;
      if (!(i in states)) states[i] = initial;
      return [states[i], (v) => (states[i] = v)];
    },
    usePackingSlipApi: () => ({
      queryKey: ['tenant'],
      get: async () => {},
      post: async (...args) => {
        posts.push(args);
        return post(...args);
      },
    }),
    useRefreshPackingSlips: () => async () => {
      refreshed++;
    },
    useQuery: () => ({
      data:
        name === 'CorrectionChoices'
          ? data
          : [{ ...option, id: 1, customerName: 'Example Customer' }],
      isLoading: false,
      isFetching: false,
      isError: false,
      refetch: () => {
        retried++;
      },
      ...query,
    }),
    styles: {},
    Intent: {},
    packingSlipError: (e) => e.message,
    Button: 'button',
    Dialog: 'dialog',
    Callout: 'callout',
    Spinner: 'spinner',
  };
  const component = new Function(
    ...Object.keys(env),
    `${code};return ${name};`,
  )(...Object.values(env));
  const render = () => {
    cursor = 0;
    return component(
      name === 'CorrectionChoices'
        ? {
            slipId: 7,
            version: 3,
            invoice,
            value: [],
            onChange: (v) => changes.push(v),
            disabled: false,
            ...props,
          }
        : { canEdit: true, onClose: () => {}, ...props },
    );
  };
  return {
    render,
    posts,
    changes,
    get refreshed() {
      return refreshed;
    },
    get retried() {
      return retried;
    },
  };
}
(async () => {
  const choices = mount('CorrectionChoices');
  const checkbox = nodes(choices.render()).find((n) => n.type === 'input');
  assert.equal(checkbox.props.checked, false);
  checkbox.props.onChange({ target: { checked: true } });
  assert.deepEqual(choices.changes, [[option.key]]);
  assert.equal(
    nodes(
      mount('CorrectionChoices', {}, { value: [option.key] }).render(),
    ).find((n) => n.type === 'input').props.checked,
    true,
  );
  for (const query of [
    { isLoading: true },
    { isError: true, error: new Error('Could not load') },
    { data: { ...data, slipVersion: 4 } },
    { data: { ...data, invoiceFingerprint: 'changed' } },
  ])
    assert.equal(
      nodes(mount('CorrectionChoices', query).render()).some(
        (n) => n.type === 'input',
      ),
      false,
    );
  assert.equal(
    mount('CorrectionChoices', { data: { ...data, options: [] } }).render(),
    null,
  );
  assert.equal(
    nodes(mount('CorrectionChoices', { isFetching: true }).render()).find(
      (n) => n.type === 'fieldset',
    ).props.disabled,
    true,
  );
  assert.equal(
    nodes(mount('CorrectionChoices', {}, { disabled: true }).render()).find(
      (n) => n.type === 'fieldset',
    ).props.disabled,
    true,
  );
  const five = Array.from({ length: 5 }, (_, i) => ({
    ...option,
    key: 'customer:LABEL' + i,
  }));
  const limited = mount(
    'CorrectionChoices',
    { data: { ...data, options: five } },
    { value: five.slice(0, 4).map((o) => o.key) },
  );
  assert.equal(
    nodes(limited.render()).filter((n) => n.type === 'input')[4].props.disabled,
    true,
    'A fifth correction cannot be selected',
  );
  const retry = mount('CorrectionChoices', {
    isError: true,
    error: new Error('Could not load'),
  });
  nodes(retry.render())
    .find((n) => n.type === 'button')
    .props.onClick();
  assert.equal(retry.retried, 1);
  const readonly = mount('CorrectionMemoryDialog', {}, { canEdit: false });
  assert.equal(
    nodes(readonly.render()).some(
      (n) => n.type === 'button' && text(n) === 'Forget',
    ),
    false,
  );
  assert.match(
    text(mount('CorrectionMemoryDialog', { data: [] }).render()),
    /No corrections remembered yet/,
  );
  let release;
  const pending = new Promise((resolve) => (release = resolve));
  const memory = mount('CorrectionMemoryDialog', {}, {}, () => pending);
  const saving = nodes(memory.render())
    .find((n) => n.type === 'button' && text(n) === 'Forget')
    .props.onClick();
  assert.equal(
    nodes(memory.render()).find(
      (n) => n.type === 'button' && text(n) === 'Forget',
    ).props.disabled,
    true,
  );
  assert.equal(memory.render().props.onClose, undefined);
  release({});
  await saving;
  assert.deepEqual(memory.posts, [['/correction-memories/1/forget']]);
  assert.equal(memory.refreshed, 1);
  const failed = mount('CorrectionMemoryDialog', {}, {}, async () => {
    throw Error('Cannot forget');
  });
  await nodes(failed.render())
    .find((n) => n.type === 'button' && text(n) === 'Forget')
    .props.onClick();
  assert.match(text(failed.render()), /Cannot forget/);
  assert.equal(failed.refreshed, 0);
  console.log(
    'Correction memory UI checks passed: explicit opt-in, source/fingerprint guards, loading/error/retry, read-only access, forget request, busy state, refresh and failure.',
  );
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
