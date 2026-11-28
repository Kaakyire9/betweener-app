const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

const root = 'file:///fixture-cache/chat-document-previews/';
const name = '00000000-0000-4000-8000-000000000001';
const previewDir = root + name + '/';
const previewFile = previewDir + 'document.pdf';
const source = 'file:///authorized/cache.pdf';
const compiled = ts.transpileModule(readFileSync('lib/chat/media/chat-document-preview.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;

const fixture = () => {
  const files = new Set([source]);
  const directories = new Set([root]);
  let failedDeletes = 0;
  let startCopy;
  let finishCopy;
  const copying = new Promise((resolve) => { startCopy = resolve; });
  const continueCopy = new Promise((resolve) => { finishCopy = resolve; });
  const api = {};
  runInNewContext(compiled, {
    exports: api,
    require: (module) => {
      if (module === 'expo-crypto') return { randomUUID: () => name };
      assert.equal(module, 'expo-file-system/legacy');
      return {
        cacheDirectory: 'file:///fixture-cache/',
        getInfoAsync: async (uri) => ({ exists: directories.has(uri) || files.has(uri) }),
        readDirectoryAsync: async (uri) => [...directories]
          .filter((dir) => dir !== uri && dir.startsWith(uri))
          .map((dir) => dir.slice(uri.length, -1)),
        makeDirectoryAsync: async (uri) => { directories.add(uri); },
        copyAsync: async ({ from, to }) => {
          assert.ok(files.has(from));
          startCopy();
          await continueCopy;
          files.add(to);
        },
        deleteAsync: async (uri) => {
          if (failedDeletes > 0) {
            failedDeletes -= 1;
            throw new Error('synthetic_delete_failure');
          }
          for (const file of files) if (file.startsWith(uri)) files.delete(file);
          directories.delete(uri);
        },
      };
    },
  });
  return {
    ...api, files, directories, copying, finishCopy,
    failNextDeletes(count) { failedDeletes = count; },
  };
};

test('an authorized document preview exposes one isolated copy and supports repeated cleanup', async () => {
  const { prepareChatDocumentPreview, copying, finishCopy, files } = fixture();
  const preparation = prepareChatDocumentPreview({
    sourceUri: source, fileName: 'example.pdf', isCurrent: () => true,
  });
  await copying;
  finishCopy();
  const preview = await preparation;
  assert.equal(preview.uri, previewFile);
  assert.equal(preview.readAccessRoot, previewDir);
  assert.ok(files.has(preview.uri));
  await preview.cleanup();
  await preview.cleanup();
  assert.deepEqual([...files], [source]);
});

test('late document copy is never adopted and failed deletion is retried', async () => {
  const { prepareChatDocumentPreview, recoverChatDocumentPreviews, copying, finishCopy, files, failNextDeletes } = fixture();
  let active = true;
  const preparation = prepareChatDocumentPreview({
    sourceUri: source, fileName: 'example.pdf', isCurrent: () => active,
  });
  await copying;
  active = false;
  failNextDeletes(1);
  finishCopy();
  await assert.rejects(preparation, /chat_document_preview_retired/);
  assert.ok(files.has(previewFile));
  await recoverChatDocumentPreviews();
  assert.deepEqual([...files], [source]);
});

test('restart recovery sweeps managed preview copies without deleting unrelated data', async () => {
  const { recoverChatDocumentPreviews, directories, files } = fixture();
  const oldDir = root + '1792436800000-abcd/';
  const unrelatedDir = root + 'unrelated/';
  directories.add(oldDir);
  directories.add(previewDir);
  directories.add(unrelatedDir);
  files.add(oldDir + 'document.txt');
  files.add(previewFile);
  files.add(unrelatedDir + 'unrelated.txt');
  await recoverChatDocumentPreviews();
  assert.deepEqual([...files], [source, unrelatedDir + 'unrelated.txt']);
});
