const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function fixture(uuids) {
  const dir = 'file://cache/owner/';
  const files = new Map([[`${dir}old/photo.jpg`, 'original bytes']]);
  const dirs = new Set([dir, `${dir}old/`]);
  let failCopy = false;
  const source = ts.createSourceFile('chat-store.ts', readFileSync('lib/offline/chat-store.ts', 'utf8'),
    ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const declaration = source.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === 'stageOfflineChatUpload');
  assert.ok(declaration);
  const code = ts.transpileModule(`${declaration.getText(source)}\nmodule.exports = stageOfflineChatUpload;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const module = { exports: null };
  vm.runInNewContext(code, { module, exports: {},
    ensureOfflineChatUploadDir: async () => dir,
    randomUUID: () => uuids.shift(), sanitizeFileName: (name) => name,
    assertLocalStorageCapacity: async () => {},
    FileSystem: {
      getInfoAsync: async (uri) => ({ exists: files.has(uri), size: files.get(uri)?.length ?? 0 }),
      makeDirectoryAsync: async (uri, options) => {
        assert.equal(options.intermediates, false);
        if (dirs.has(uri)) throw new Error('directory exists');
        dirs.add(uri);
      },
      copyAsync: async ({ from, to }) => {
        if (failCopy) {
          files.set(to, 'partial bytes');
          throw new Error('copy failed');
        }
        files.set(to, files.get(from));
      },
    },
  });
  return { stage: module.exports, files, dirs, failCopy: () => { failCopy = true; } };
}

test('restaging a pending file produces a separately owned copy', async () => {
  const f = fixture(['new-one', 'new-two']);
  const source = 'file://cache/owner/old/photo.jpg';
  const first = await f.stage('owner', source, 'photo.jpg');
  const second = await f.stage('owner', source, 'photo.jpg');
  assert.notEqual(first, source);
  assert.notEqual(first, second);
  f.files.delete(first);
  assert.equal(f.files.get(source), 'original bytes');
  assert.equal(f.files.get(second), 'original bytes');
});

test('a name collision rejects before touching the previously staged source', async () => {
  const f = fixture(['old']);
  await assert.rejects(f.stage('owner', 'file://cache/owner/old/photo.jpg', 'photo.jpg'), /directory exists/);
  assert.equal(f.files.get('file://cache/owner/old/photo.jpg'), 'original bytes');
});

test('a failed copy never deletes an already staged source', async () => {
  const f = fixture(['fresh']);
  f.failCopy();
  await assert.rejects(f.stage('owner', 'file://cache/owner/old/photo.jpg', 'photo.jpg'), /copy failed/);
  assert.equal(f.files.get('file://cache/owner/old/photo.jpg'), 'original bytes');
  // Rejection does not prove native I/O has terminated; preserve the partial
  // file and its operation directory until a safe cleanup contract exists.
  assert.equal(f.files.get('file://cache/owner/fresh/photo.jpg'), 'partial bytes');
  assert.equal(f.dirs.has('file://cache/owner/fresh/'), true);
});

test('the visual cache accepts only the current owner’s old and new staged paths', async () => {
  const file = ts.createSourceFile('visual-cache-store.ts', readFileSync('lib/offline/visual-cache-store.ts', 'utf8'),
    ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let declaration;
  const walk = (node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(file) === 'resolveLocalUri') declaration = node;
    ts.forEachChild(node, walk);
  };
  walk(file);
  assert.ok(declaration);
  const code = ts.transpileModule(`const resolveLocalUri = ${declaration.initializer.getText(file)}; module.exports = resolveLocalUri;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const module = { exports: null };
  vm.runInNewContext(code, { module,
    normalizeLocalUri: (uri) => uri,
    cacheRelativePath: (uri) => uri.replace('file://cache/', ''),
    isCurrent: () => true,
    digestStringAsync: async (_algorithm, owner) => owner,
    CryptoDigestAlgorithm: { SHA256: 'sha256' },
  });
  const lease = { owner: { userId: 'owner' } };
  const oldPath = 'file://cache/offline-chat-uploads/owner/old.jpg';
  const newPath = 'file://cache/offline-chat-uploads/owner/00000000-0000-4000-8000-000000000001/photo.jpg';
  assert.equal(await module.exports(lease, oldPath), oldPath);
  assert.equal(await module.exports(lease, newPath), newPath);
  assert.equal(await module.exports(lease, newPath.replace('/owner/', '/other/')), null);
  assert.equal(await module.exports(lease, newPath.replace('00000000-0000-4000-8000-000000000001', 'arbitrary')), null);
});

test('the actual cleanup helper retains ambiguous legacy and operation-scoped files', async () => {
  const source = ts.createSourceFile('chat-store.ts', readFileSync('lib/offline/chat-store.ts', 'utf8'),
    ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const declaration = source.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === 'removeStagedOfflineChatUpload');
  assert.ok(declaration);
  const code = ts.transpileModule(`${declaration.getText(source)}\nmodule.exports = removeStagedOfflineChatUpload;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const root = 'file:///cache/offline-chat-uploads/';
  const removed = [];
  const valid = `${root}owner/00000000-0000-4000-8000-000000000001/photo.jpg`;
  const legacy = `${root}owner/legacy-photo.jpg`;
  const files = new Set([valid, legacy]);
  const module = { exports: null };
  const { isChatStagedUploadPath } = require('../lib/offline/chat-staged-upload-path.ts');
  vm.runInNewContext(code, { module, exports: {}, isChatStagedUploadPath, OFFLINE_CHAT_UPLOAD_DIR: root,
    FileSystem: { cacheDirectory: 'file:///cache/', deleteAsync: async (uri) => { removed.push(uri); files.delete(uri); } },
  });
  await module.exports(`${root}owner/../private`);
  await module.exports(`${root}owner/%2e%2e/private`);
  await module.exports(`${root}owner/00000000-0000-4000-8000-000000000001`);
  assert.deepEqual(removed, []);
  // Another pending operation can hold either URI when this send settles.
  const otherPending = [valid, legacy];
  await module.exports(valid);
  await module.exports(legacy);
  // Recorded older clients can share either path between queued operations.
  assert.deepEqual(removed, []);
  for (const uri of otherPending) assert.equal(files.has(uri), true);
});
