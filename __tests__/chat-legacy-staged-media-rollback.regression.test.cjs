// Source-level downgrade rehearsal; the recorded commits are not attested binaries.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const vm = require('node:vm');
const ts = require('typescript');

const references = [
  ['recorded reference', 'ac672bd796c5e42f174e5be5a736af5eee85c66f'],
  ['iOS build metadata', 'c1d9c79d68eb25db2870bbc52e8b76d13619d577'],
  ['Android build metadata', 'b2955749a444628752198417051b6bd2cfae6d73'],
];

for (const [label, revision] of references) {
  test(`${label} reuses and can remove a newer UUID-scoped pending source after rollback`, async () => {
    const source = execFileSync('git', ['show', `${revision}:lib/offline/chat-store.ts`], { encoding: 'utf8' });
    const ast = ts.createSourceFile('legacy-chat-store.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const declarations = new Map();
    for (const statement of ast.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name &&
        ['stageOfflineChatUpload', 'removeStagedOfflineChatUpload'].includes(statement.name.text)) {
        declarations.set(statement.name.text, statement.getText(ast).replace(/^export\s+/, ''));
      }
    }
    assert.equal(declarations.size, 2, 'both functions must come from the recorded source');
    const js = ts.transpileModule(`${[...declarations.values()].join('\n')}\nmodule.exports = { stageOfflineChatUpload, removeStagedOfflineChatUpload };`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    const root = 'file:///cache/offline-chat-uploads/';
    const ownerDirectory = `${root}${'a'.repeat(64)}/`;
    const scoped = `${ownerDirectory}7e6a3792-06a4-4d48-9b99-286534ff9fa1/photo.jpg`;
    const files = new Set([scoped]);
    const sandbox = {
      module: { exports: {} }, OFFLINE_CHAT_UPLOAD_DIR: root,
      ensureOfflineChatUploadDir: async () => ownerDirectory,
      FileSystem: {
        getInfoAsync: async (uri) => ({ exists: files.has(uri), size: 1 }),
        copyAsync: async () => assert.fail('the recorded client reuses this URI rather than copying it'),
        deleteAsync: async (uri) => { files.delete(uri); },
      },
      assertLocalStorageCapacity: async () => {},
      sanitizeFileName: (name) => name,
    };
    vm.runInNewContext(js, sandbox, { timeout: 1000 });
    const reused = await sandbox.module.exports.stageOfflineChatUpload(scoped, 'photo.jpg');
    assert.equal(reused, scoped, 'the newer UUID directory does not prevent legacy source reuse');
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('create table pending (id text primary key, payload_json text not null)');
      const insert = db.prepare('insert into pending values (?, ?)');
      insert.run('newer-send', JSON.stringify({ localUri: scoped }));
      insert.run('older-send', JSON.stringify({ localUri: reused }));
      // Model completion of the older send while the newer send remains pending.
      db.prepare('delete from pending where id = ?').run('older-send');
      await sandbox.module.exports.removeStagedOfflineChatUpload(reused);
      const stillQueued = JSON.parse(db.prepare('select payload_json from pending where id = ?').get('newer-send').payload_json);
      assert.equal(files.has(stillQueued.localUri), false,
        'one send can remove a source another send still references');
    } finally {
      db.close();
    }
  });
}

for (const [label, revision] of references) {
  test(`${label} isolates a newer sibling staging root but cannot erase it on sign-out`, async () => {
    const source = execFileSync('git', ['show', `${revision}:lib/offline/chat-store.ts`], { encoding: 'utf8' });
    const ast = ts.createSourceFile('legacy-chat-store.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const names = ['stageOfflineChatUpload', 'removeStagedOfflineChatUpload', 'clearStagedOfflineChatUploadsForOwner'];
    const declarations = ast.statements.filter((statement) =>
      ts.isFunctionDeclaration(statement) && statement.name && names.includes(statement.name.text),
    ).map((statement) => statement.getText(ast).replace(/^export\s+/, ''));
    assert.equal(declarations.length, names.length, 'all functions must come from recorded source');
    const js = ts.transpileModule(`${declarations.join('\n')}\nmodule.exports = { ${names.join(', ')} };`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;

    // A sibling root is intentional: a child of the old root passes its prefix check.
    const root = 'file:///cache/offline-chat-uploads/';
    const owner = 'a'.repeat(64);
    const ownerDirectory = `${root}${owner}/`;
    const isolated = `file:///cache/offline-chat-uploads-v2/${owner}/operation/photo.jpg`;
    const files = new Set([isolated]);
    const sandbox = {
      module: { exports: {} }, OFFLINE_CHAT_UPLOAD_DIR: root,
      ensureOfflineChatUploadDir: async () => ownerDirectory,
      getOfflineCacheOwnerDirectoryForId: async () => owner,
      FileSystem: {
        cacheDirectory: 'file:///cache/',
        getInfoAsync: async (uri) => ({ exists: files.has(uri), size: 1 }),
        copyAsync: async ({ from, to }) => { assert.ok(files.has(from)); files.add(to); },
        deleteAsync: async (uri) => {
          for (const file of files) if (file === uri || (uri.endsWith('/') && file.startsWith(uri))) files.delete(file);
        },
      },
      assertLocalStorageCapacity: async () => {}, sanitizeFileName: (name) => name,
    };
    vm.runInNewContext(js, sandbox, { timeout: 1000 });
    const legacy = sandbox.module.exports;
    const copied = await legacy.stageOfflineChatUpload(isolated, 'photo.jpg');
    assert.notEqual(copied, isolated, 'old staging must make a separate copy');
    assert.ok(copied.startsWith(ownerDirectory));
    await legacy.removeStagedOfflineChatUpload(copied);
    await legacy.removeStagedOfflineChatUpload(isolated);
    assert.equal(files.has(copied), false);
    assert.equal(files.has(isolated), true, 'legacy ordinary cleanup cannot remove the new pending source');

    await legacy.clearStagedOfflineChatUploadsForOwner('owner');
    assert.equal(files.has(isolated), true,
      'legacy sign-out cleanup also cannot erase the sibling root; this requires an explicit privacy solution');
  });
}
