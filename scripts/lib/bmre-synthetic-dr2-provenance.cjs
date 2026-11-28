// Metadata-only fingerprints for the disposable DR2 rehearsal. These do not
// certify the content or origin of the schema, image, or seed data.
const { createHash } = require('node:crypto');

const digest = (value) => createHash('sha256').update(value).digest('hex');
const normalizeCatalog = (catalog) => catalog.replace(/^\\(?:restrict|unrestrict) \S+\r?$/gm, '');

function parseExpected(args) {
  const parse = (name) => {
    const prefix = `--expected-${name}-sha256=`;
    const matches = args.filter((arg) => arg.startsWith(`--expected-${name}-sha256`));
    if (matches.length > 1) throw new Error(`Duplicate ${name} fingerprint`);
    if (!matches.length) return null;
    if (!matches[0].startsWith(prefix)) throw new Error(`Invalid ${name} fingerprint`);
    const value = matches[0].slice(prefix.length);
    if (!/^[a-f0-9]{64}$/.test(value)) throw new Error(`Invalid ${name} fingerprint`);
    return value;
  };
  const catalog = parse('catalog');
  const roles = parse('roles');
  const image = parse('image');
  if (new Set([!!catalog, !!roles, !!image]).size !== 1) {
    throw new Error('Catalog, role and image fingerprints are required together');
  }
  return { catalog, roles, image };
}

function inspectBaseline(catalog, roles, imageId, expected) {
  if (typeof catalog !== 'string' || !catalog || typeof roles !== 'string' || !roles
    || !/^sha256:[a-f0-9]{64}$/.test(imageId)) throw new Error('Invalid fixture baseline metadata');
  const result = { catalog: digest(normalizeCatalog(catalog)), roles: digest(roles), imageId };
  if (expected.catalog && (expected.catalog !== result.catalog || expected.roles !== result.roles
    || `sha256:${expected.image}` !== result.imageId)) {
    throw new Error('Local schema, role or image baseline changed; fixture was not started');
  }
  return result;
}

function createInputRecorder(read, onInput) {
  const observed = new Map();
  return (name) => {
    const bytes = read(name);
    const hash = digest(bytes);
    if (observed.has(name) && observed.get(name) !== hash) throw new Error(`Fixture input changed during run: ${name}`);
    if (!observed.has(name)) {
      observed.set(name, hash);
      onInput(name, hash);
    }
    return bytes;
  };
}

module.exports = { createInputRecorder, digest, inspectBaseline, normalizeCatalog, parseExpected };
