const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const ts = require('typescript');
const React = require('react');

const source = fs.readFileSync(
  __dirname + '/InvoiceFloatingActions.tsx',
  'utf8',
);
const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
    jsx: ts.JsxEmit.ReactJSX,
    esModuleInterop: true,
  },
});

// Exercise the actual footer handlers, including the popover menu and dialog.
function editor({
  dirty = false,
  invoice = { id: 42, isDelivered: true },
} = {}) {
  const events = [];
  let pending;
  const useState = () => [
    pending,
    (value) => {
      pending = value;
    },
  ];
  const imports = {
    react: { ...React, useState },
    formik: {
      useFormikContext: () => ({
        dirty,
        submitForm: () => events.push('submit'),
      }),
    },
    '@blueprintjs/core': {
      Button: 'button',
      ButtonGroup: 'button-group',
      Menu: 'menu',
      Popover: 'popover',
      MenuItem: 'menuitem',
      Dialog: 'dialog',
      Classes: {},
      Intent: {},
      Position: {},
    },
    './InvoiceFormProvider': {
      useInvoiceFormContext: () => ({
        invoice,
        isNewMode: !invoice,
        setSubmitPayload: (value) => events.push(value),
      }),
    },
    './InvoiceEntryWorkspace.module.scss': {},
    '@/components': { Group: 'group', FormattedMessage: 'message' },
    '@/components/PageForm': { PageForm: { FooterActions: 'footer' } },
    '@/hooks/useCustomerReturnTo': { useCustomerReturnTo: () => null },
    'react-router-dom': { useHistory: () => ({}) },
  };
  const out = {};
  new Function('require', 'exports', outputText)(
    (id) => imports[id] ?? require(id),
    out,
  );
  function find(label, inDialog = false) {
    function visit(el, inside = false) {
      if (!React.isValidElement(el)) return;
      if (el.type === 'dialog' && !el.props.isOpen) return;
      inside = inside || el.type === 'dialog';
      if (
        (!inDialog || inside) &&
        (el.props.children === label || el.props.text === label)
      )
        return el;
      return (
        visit(el.props.content, inside) ||
        React.Children.toArray(el.props.children)
          .map((child) => visit(child, inside))
          .find(Boolean)
      );
    }
    return visit(
      out.InvoiceFloatingActions({
        onDocument: (id, action) => events.push([id, action]),
      }),
    );
  }
  function click(label, inDialog) {
    const el = find(label, inDialog);
    assert.ok(el, label);
    assert.notEqual(el.props.type, 'submit');
    el.props.onClick();
  }
  return { events, click, find };
}

for (const [label, action] of [
  ['Preview / print invoice', 'invoice-preview'],
  ['Download invoice PDF', 'invoice-pdf'],
  ['Packing slip', 'packing-slip-preview'],
  ['Download packing slip', 'packing-slip'],
]) {
  test(label + ' reads an unchanged invoice without submitting', () => {
    const form = editor();
    form.click(label);
    assert.deepEqual(form.events, [[42, action]]);
  });
  test(
    label + ' lets the user cancel or use the saved copy without submitting',
    () => {
      const form = editor({ dirty: true });
      form.click(label);
      assert.deepEqual(form.events, []);
      form.click('Cancel', true);
      assert.equal(form.find('Use last saved PDF'), undefined);
      form.click(label);
      form.click('Use last saved PDF');
      assert.deepEqual(form.events, [[42, action]]);
    },
  );
  test(
    label + ' saves only on confirmation and preserves delivery status',
    () => {
      for (const invoice of [
        null,
        { id: 42, isDelivered: false },
        { id: 42, isDelivered: true },
      ]) {
        const form = editor({ invoice, dirty: !!invoice });
        form.click(label);
        assert.deepEqual(form.events, []);
        if (!invoice) assert.equal(form.find('Use last saved PDF'), undefined);
        form.click('Save and continue');
        assert.deepEqual(form.events, [
          { action, deliver: !!invoice?.isDelivered },
          'submit',
        ]);
      }
    },
  );
}
