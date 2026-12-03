#!/usr/bin/env node
/**
 * Decrypt data.enc with XLIKES_PASSWORD (never printed) and check record count.
 * Also confirms a wrong password fails.
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decryptFile } from './decrypt-lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const siteDir = resolve(process.argv[2] || resolve(here, '../repo-root/site'));
const expectedTotal = Number(process.argv[3] || 15639);

function die(msg) {
  console.error('FAIL:', msg);
  process.exit(1);
}

const password = process.env.XLIKES_PASSWORD;
if (password == null || password === '') {
  die('XLIKES_PASSWORD is not set');
}

const encPath = resolve(siteDir, 'data.enc');
if (!existsSync(encPath)) die(`missing ${encPath}`);
const buf = readFileSync(encPath);

let payload;
try {
  const json = decryptFile(buf, password);
  payload = JSON.parse(json.toString('utf8'));
} catch (e) {
  die(`decrypt with the configured password failed (${e.name || 'Error'})`);
}

const count = Array.isArray(payload.posts) ? payload.posts.length : -1;
const totalField = payload.total;
console.log(`decrypted record count: ${count}`);
console.log(`payload.total: ${totalField}`);
if (count !== expectedTotal) {
  die(`record count ${count} !== expected ${expectedTotal}`);
}
if (totalField !== expectedTotal) {
  die(`payload.total ${totalField} !== expected ${expectedTotal}`);
}

let wrongFailed = false;
try {
  decryptFile(buf, password + '-wrong-' + Math.random().toString(36).slice(2));
} catch {
  wrongFailed = true;
}
if (!wrongFailed) {
  die('wrong password unexpectedly succeeded');
}
console.log('wrong password: failed as expected');

if (payload.counts) {
  console.log('genre counts:');
  for (const [g, n] of Object.entries(payload.counts)) {
    console.log(`  ${g}: ${n}`);
  }
}
console.log('VERIFY_OK');
