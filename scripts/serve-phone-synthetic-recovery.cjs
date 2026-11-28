/* global __dirname */
'use strict';

// Local, synthetic-only helper. One immutable page, no data upload endpoint.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const file = path.join(__dirname, '..', 'harnesses', 'bmre-phone-recovery', 'synthetic-recovery.html');
const page = fs.readFileSync(file);
const hash = crypto.createHash('sha256').update(page).digest('hex');
const server = http.createServer((request, response) => {
  if (request.method !== 'GET' || request.url !== '/') {
    response.writeHead(404, { 'Cache-Control': 'no-store' });
    response.end();
    return;
  }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': page.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  response.end(page);
});
server.listen(18875, '127.0.0.1', () => console.log(`Synthetic page listening locally; SHA-256 ${hash}`));
