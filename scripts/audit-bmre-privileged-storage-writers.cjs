/* global __dirname */
const path = require('node:path');
const { auditPrivilegedStorageWriters } = require('./lib/bmre-privileged-storage-writer-inventory.cjs');

const root = path.resolve(__dirname, '..');
const result = auditPrivilegedStorageWriters(root);
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
if (result.errors.length) process.exitCode = 1;
