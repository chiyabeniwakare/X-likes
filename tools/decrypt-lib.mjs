/**
 * Shared decrypt helpers for verify.mjs (Node). Never logs the password.
 */
import { pbkdf2Sync, createDecipheriv } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

export const MAGIC = Buffer.from('XLIK1');
export const KEY_LEN = 32;
export const TAG_LEN = 16;

export function deriveKey(password, salt, iterations) {
  return pbkdf2Sync(password, salt, iterations, KEY_LEN, 'sha256');
}

export function parseEnc(buf) {
  if (buf.length < 5 + 4 + 1 + 1 || buf.subarray(0, 5).toString() !== 'XLIK1') {
    throw new Error('invalid data.enc header');
  }
  let o = 5;
  const iter = buf.readUInt32BE(o); o += 4;
  const saltLen = buf.readUInt8(o); o += 1;
  const salt = buf.subarray(o, o + saltLen); o += saltLen;
  const ivLen = buf.readUInt8(o); o += 1;
  const iv = buf.subarray(o, o + ivLen); o += ivLen;
  const body = buf.subarray(o);
  if (body.length <= TAG_LEN) throw new Error('ciphertext too short');
  return { iter, salt, iv, ciphertext: body.subarray(0, body.length - TAG_LEN), tag: body.subarray(body.length - TAG_LEN) };
}

export function decryptFile(buf, password) {
  const { iter, salt, iv, ciphertext, tag } = parseEnc(buf);
  const key = deriveKey(password, salt, iter);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return gunzipSync(plain);
}
