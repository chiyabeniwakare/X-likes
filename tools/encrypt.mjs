#!/usr/bin/env node
/**
 * Encrypt a plaintext likes JSON for the public GitHub Pages site.
 *
 * Password is read ONLY from the environment variable XLIKES_PASSWORD.
 * The value is never printed, logged, or written to a file.
 *
 * Usage:
 *   XLIKES_PASSWORD='…' node tools/encrypt.mjs \
 *     --in /workspace/x-likes-site/data/likes.json \
 *     --out-dir /workspace/x-likes-site/site
 *
 * Writes:
 *   <out-dir>/data.enc        (binary: header + ciphertext + GCM tag)
 *   <out-dir>/data.meta.json  (kdf params, salt, iv; not secret)
 */
import { readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pbkdf2Sync, randomBytes, createCipheriv } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const MAGIC = Buffer.from('XLIK1'); // 5 bytes
const ITERATIONS = 310_000;
const SALT_LEN = 16;
const IV_LEN = 12;
const KEY_LEN = 32;
const TAG_LEN = 16;
const MAX_CHUNK = 20 * 1024 * 1024; // keep each output file under ~20MB

function die(msg) {
  console.error(msg);
  process.exit(1);
}

function parseArgs(argv) {
  const out = { in: null, outDir: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--in') out.in = argv[++i];
    else if (a === '--out-dir') out.outDir = argv[++i];
    else if (a === '-h' || a === '--help') {
      console.log(
        'Usage: node tools/encrypt.mjs --in <plaintext.json> --out-dir <site-dir>\n' +
          'Password: env XLIKES_PASSWORD (never pass on the command line).',
      );
      process.exit(0);
    } else {
      die(`unknown argument: ${a}`);
    }
  }
  return out;
}

function getPassword() {
  const pw = process.env.XLIKES_PASSWORD;
  if (pw == null || pw === '') {
    die('XLIKES_PASSWORD is not set (or empty). Set it in the environment; do not pass it as an argument.');
  }
  return pw;
}

function deriveKey(password, salt, iterations) {
  return pbkdf2Sync(password, salt, iterations, KEY_LEN, 'sha256');
}

function encryptChunk(plaintext, key) {
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { iv, body: Buffer.concat([ciphertext, tag]) };
}

/**
 * File layout of data.enc (and data-2.enc, … if split):
 *   magic[5] "XLIK1"
 *   iter uint32 BE
 *   saltLen uint8
 *   salt
 *   ivLen uint8
 *   iv
 *   payload = ciphertext || 16-byte GCM tag
 */
function packFile(iterations, salt, iv, body) {
  const header = Buffer.alloc(5 + 4 + 1 + salt.length + 1 + iv.length);
  let o = 0;
  MAGIC.copy(header, o); o += 5;
  header.writeUInt32BE(iterations, o); o += 4;
  header.writeUInt8(salt.length, o); o += 1;
  salt.copy(header, o); o += salt.length;
  header.writeUInt8(iv.length, o); o += 1;
  iv.copy(header, o);
  return Buffer.concat([header, body]);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.in || !args.outDir) {
    die('required: --in <plaintext.json> --out-dir <site-dir>');
  }
  const inPath = resolve(args.in);
  const outDir = resolve(args.outDir);

  // Refuse to encrypt a file that already lives under site/ — plaintext must stay outside.
  const normOut = outDir.replace(/\\/g, '/');
  const normIn = inPath.replace(/\\/g, '/');
  if (normIn === normOut || normIn.startsWith(normOut.replace(/\/$/, '') + '/')) {
    die('refusing to read plaintext from inside --out-dir (site/). Keep the source outside site/.');
  }

  const password = getPassword();
  const raw = readFileSync(inPath);
  const compressed = gzipSync(raw, { level: 9 });
  const salt = randomBytes(SALT_LEN);
  const key = deriveKey(password, salt, ITERATIONS);

  // One gzip blob is expected to stay well under 20MB. If it does not, split
  // the JSON `posts` array across equally keyed chunks (same password, salt).
  mkdirSync(outDir, { recursive: true });

  const files = [];
  if (compressed.length + 64 < MAX_CHUNK) {
    const { iv, body } = encryptChunk(compressed, key);
    const packed = packFile(ITERATIONS, salt, iv, body);
    const name = 'data.enc';
    writeFileSync(resolve(outDir, name), packed);
    files.push({
      file: name,
      bytes: packed.length,
      iv: iv.toString('base64'),
    });
  } else {
    // Split posts so each gzip+header stays under the cap.
    const data = JSON.parse(raw.toString('utf8'));
    const posts = data.posts;
    const base = { v: data.v, total: data.total, genres: data.genres, authors: data.authors, counts: data.counts };
    let chunkPosts = [];
    let idx = 1;
    const flush = () => {
      const part = { ...base, posts: chunkPosts, chunk: idx, partial: true };
      const gz = gzipSync(Buffer.from(JSON.stringify(part)), { level: 9 });
      const { iv, body } = encryptChunk(gz, key);
      const packed = packFile(ITERATIONS, salt, iv, body);
      if (packed.length > MAX_CHUNK) {
        die(`chunk ${idx} is still over 20MB after split; aborting`);
      }
      const name = idx === 1 ? 'data.enc' : `data-${idx}.enc`;
      writeFileSync(resolve(outDir, name), packed);
      files.push({ file: name, bytes: packed.length, iv: iv.toString('base64'), posts: chunkPosts.length });
      idx += 1;
      chunkPosts = [];
    };
    for (const p of posts) {
      chunkPosts.push(p);
      // rough flush when uncompressed posts might get large
      if (JSON.stringify(chunkPosts).length > 8 * 1024 * 1024) flush();
    }
    if (chunkPosts.length) flush();
    // rewrite last? already flushed
  }

  const meta = {
    v: 1,
    kdf: 'PBKDF2-SHA256',
    iter: ITERATIONS,
    salt: salt.toString('base64'),
    algo: 'AES-256-GCM',
    tagBits: 128,
    ivLen: IV_LEN,
    enc: 'gzip',
    files: files.map((f) => ({ file: f.file, bytes: f.bytes, iv: f.iv, posts: f.posts })),
  };
  writeFileSync(resolve(outDir, 'data.meta.json'), JSON.stringify(meta, null, 2) + '\n');

  const inBytes = statSync(inPath).size;
  console.log(`plaintext: ${inBytes} bytes (path omitted)`);
  console.log(`gzip: ${compressed.length} bytes`);
  console.log(`kdf: PBKDF2-SHA256, ${ITERATIONS} iterations, salt ${SALT_LEN} bytes`);
  console.log(`cipher: AES-256-GCM, iv ${IV_LEN} bytes, tag ${TAG_LEN} bytes`);
  for (const f of files) {
    console.log(`wrote ${f.file} (${f.bytes} bytes)`);
  }
  console.log('wrote data.meta.json');
  // password goes out of scope; never printed.
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();

export { deriveKey, ITERATIONS, MAGIC, KEY_LEN, TAG_LEN, IV_LEN, SALT_LEN };
