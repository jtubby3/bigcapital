// Catch CommonJS calls accidentally left in the browser's price-history chunk.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const directory = process.argv[2] || path.resolve(__dirname, '../dist/assets');
const files = fs.readdirSync(directory).filter(name => /^ItemPriceHistory-.*\.js$/.test(name));
if (!files.length) throw new Error('Built price-history JavaScript was not found.');
const failures = [];
for (const name of files) {
  const source = ts.createSourceFile(name, fs.readFileSync(path.join(directory, name), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require') {
      const position = source.getLineAndCharacterOfPosition(node.getStart(source));
      failures.push(`${name}:${position.line + 1}: browser bundle contains a CommonJS require call`);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}
if (failures.length) throw new Error(failures.join('\n'));
console.log(`Price-history browser bundle check passed (${files.length} chunks).`);
