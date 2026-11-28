const path = require('node:path');
const ts = require('typescript');

const extensions = ['', '.ts', '.tsx', '.js', '.jsx', '.json', '.cjs', '.mjs'];
// Metro may select a platform-specific file even when a generic file exists.
// Audit every possible platform variant as well as the generic path.
const platformExtensions = ['.ios', '.android', '.native', '.web']
  .flatMap((platform) => ['.ts', '.tsx', '.js', '.jsx'].map((ext) => platform + ext));

function localSpecifiers(source, file) {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const result = new Set();
  function visit(node) {
    let arg;
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) arg = node.moduleSpecifier;
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) arg = node.moduleReference.expression;
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) arg = node.arguments[0];
    if (arg && ts.isStringLiteralLike(arg)) result.add(arg.text);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return [...result];
}

function candidates(file, specifier) {
  let base;
  if (specifier.startsWith('@/')) base = specifier.slice(2);
  else if (specifier.startsWith('.')) base = path.posix.join(path.posix.dirname(file), specifier);
  else return [];
  base = path.posix.normalize(base);
  if (base === '..' || base.startsWith('../') || path.posix.isAbsolute(base)) return [];
  return [
    ...platformExtensions.map((ext) => base + ext),
    ...extensions.map((ext) => base + ext),
    ...platformExtensions.map((ext) => `${base}/index${ext}`),
    ...extensions.slice(1).map((ext) => `${base}/index${ext}`),
  ];
}

function auditImports({ selectedSources, selected, excluded, tracked, read, follow = () => false, onScanned = () => {} }) {
  const chosen = new Map(selected.map((entry) => [entry.path, entry]));
  const omitted = new Map(excluded.map((entry) => [entry.path, entry]));
  const exists = (name) => chosen.has(name) ? chosen.get(name).status !== ' D' : tracked.has(name);
  const results = [];
  const pending = [...selectedSources];
  const scanned = new Set();
  for (let index = 0; index < pending.length; index++) {
    const file = pending[index];
    if (scanned.has(file)) continue;
    scanned.add(file);
    onScanned(file);
    for (const specifier of localSpecifiers(read(file), file)) {
      const options = candidates(file, specifier);
      if (!options.length) continue;
      const resolved = options.find(exists);
      const omittedOptions = options.filter((name) => omitted.has(name));
      if (!resolved || omittedOptions.length) results.push({ file, specifier, resolved: resolved || null, omittedOptions });
      // Follow all candidate platform variants that exist. Resolution order is
      // platform dependent; a visited set keeps helper cycles bounded.
      for (const option of options) if (exists(option) && follow(file, option)) pending.push(option);
    }
  }
  return results;
}

module.exports = { auditImports, candidates, localSpecifiers };
