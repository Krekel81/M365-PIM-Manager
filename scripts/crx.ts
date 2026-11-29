// Packs and reads CRX3 files, the signed format in which Chrome and Edge install an extension from
// outside their stores, and writes the update manifest that tells them where a version is. It only
// uses Web Crypto, so the release script runs it in Node and the tests in Vitest.
// The format: https://source.chromium.org/chromium/chromium/src/+/main:components/crx_file/crx3.proto

export type Bytes = Uint8Array<ArrayBuffer>;

const MAGIC = 'Cr24';
const FORMAT_VERSION = 3;
/** Every proof signs this, then the signed header data with its length, then the archive. */
const SIGNED_PREFIX = 'CRX3 SignedData\x00';
/** Chrome checks a sha256_with_rsa proof as RSASSA-PKCS1-v1_5 with SHA-256. */
const RSA: RsaHashedImportParams = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };

// Field numbers in crx3.proto.
const HEADER_SHA256_WITH_RSA = 2; // CrxFileHeader.sha256_with_rsa, repeated AsymmetricKeyProof
const HEADER_SIGNED_DATA = 10000; // CrxFileHeader.signed_header_data, a serialized SignedData
const PROOF_PUBLIC_KEY = 1; // AsymmetricKeyProof.public_key
const PROOF_SIGNATURE = 2; // AsymmetricKeyProof.signature
const SIGNED_CRX_ID = 1; // SignedData.crx_id, the first 16 bytes of SHA-256(public key)

/** A CRX3 file signed with one developer key. */
export interface CrxParts {
  /** SubjectPublicKeyInfo DER: the manifest's `key`, before base64. */
  publicKey: Bytes;
  signature: Bytes;
  /** The serialized SignedData, which holds the CRX ID. */
  signedData: Bytes;
  /** The zip with the extension. */
  archive: Bytes;
}

/** The extension ID of a public key, given as DER or in base64 like the manifest's `key`. */
export async function extensionId(publicKey: Bytes | string): Promise<string> {
  return idOf(await crxId(typeof publicKey === 'string' ? fromBase64(publicKey) : publicKey));
}

/** The public half of a PKCS#8 PEM private key, in base64 like the manifest's `key`. */
export async function manifestKey(privateKeyPem: string): Promise<string> {
  return toBase64(await publicKeyOf(await importPrivateKey(privateKeyPem)));
}

/** Signs the zip of an extension into a CRX3 file, as the browser's own Pack extension does. */
export async function packCrx(archive: Bytes, privateKeyPem: string): Promise<Bytes> {
  const privateKey = await importPrivateKey(privateKeyPem);
  const publicKey = await publicKeyOf(privateKey);
  const signedData = field(SIGNED_CRX_ID, await crxId(publicKey));
  const signature = new Uint8Array(await crypto.subtle.sign(RSA, privateKey, signedPayload(signedData, archive)));
  return crxFile({ publicKey, signature, signedData, archive });
}

/** Lays out a CRX3 file: magic, format version, header length, header and archive. */
export function crxFile({ publicKey, signature, signedData, archive }: CrxParts): Bytes {
  const proof = concat(field(PROOF_PUBLIC_KEY, publicKey), field(PROOF_SIGNATURE, signature));
  const header = concat(field(HEADER_SHA256_WITH_RSA, proof), field(HEADER_SIGNED_DATA, signedData));
  return concat(bytesOf(MAGIC), uint32(FORMAT_VERSION), uint32(header.length), header, archive);
}

/**
 * Reads a CRX3 file and checks its RSA proofs as Chrome does: each one has to match the contents,
 * and one has to come from the key that the CRX ID belongs to. Returns the ID and that proof.
 */
export async function readCrx(crx: Bytes): Promise<CrxParts & { id: string }> {
  if (crx.length < 12 || String.fromCharCode(...crx.subarray(0, 4)) !== MAGIC) throw new Error('This is not a CRX file.');
  const view = new DataView(crx.buffer, crx.byteOffset, crx.byteLength);
  if (view.getUint32(4, true) !== FORMAT_VERSION) throw new Error('This is not a CRX3 file.');
  const headerEnd = 12 + view.getUint32(8, true);
  if (headerEnd > crx.length) throw new Error('The CRX header runs past the end of the file.');
  const header = fields(crx.subarray(12, headerEnd));
  const archive = crx.subarray(headerEnd);
  const signedData = single(header, HEADER_SIGNED_DATA, 'signed header data');
  const id = single(fields(signedData), SIGNED_CRX_ID, 'CRX ID');
  if (id.length !== 16) throw new Error('The CRX ID is not 16 bytes long.');

  const payload = signedPayload(signedData, archive);
  let developer: Pick<CrxParts, 'publicKey' | 'signature'> | undefined;
  for (const proof of (header.get(HEADER_SHA256_WITH_RSA) ?? []).map(fields)) {
    const publicKey = single(proof, PROOF_PUBLIC_KEY, 'public key');
    const signature = single(proof, PROOF_SIGNATURE, 'signature');
    const key = await crypto.subtle.importKey('spki', publicKey, RSA, false, ['verify']);
    if (!(await crypto.subtle.verify(RSA, key, signature, payload))) throw new Error('A signature in the CRX does not match its contents.');
    if (equal(await crxId(publicKey), id)) developer = { publicKey, signature };
  }
  if (!developer) throw new Error('No signature in the CRX comes from the key that its ID belongs to.');
  return { id: idOf(id), ...developer, signedData, archive };
}

/** The update manifest that tells Chrome and Edge where to download a version of the extension. */
export function updateManifest({ id, version, codebase }: { id: string; version: string; codebase: string }): string {
  return [
    "<?xml version='1.0' encoding='UTF-8'?>",
    "<gupdate xmlns='http://www.google.com/update2/response' protocol='2.0'>",
    `  <app appid='${xmlAttribute(id)}'>`,
    `    <updatecheck codebase='${xmlAttribute(codebase)}' version='${xmlAttribute(version)}' />`,
    '  </app>',
    '</gupdate>',
    '',
  ].join('\n');
}

const XML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&apos;', '"': '&quot;' };

function xmlAttribute(value: string): string {
  return value.replace(/[&<>'"]/g, (char) => XML_ESCAPES[char]);
}

async function importPrivateKey(pem: string): Promise<CryptoKey> {
  const body = /-----BEGIN PRIVATE KEY-----([^-]+)-----END PRIVATE KEY-----/.exec(pem)?.[1];
  if (!body) throw new Error('The signing key has to be a PKCS#8 PEM (BEGIN PRIVATE KEY), the kind Chrome and Edge write.');
  // Extractable, so that its public half can be read back.
  return crypto.subtle.importKey('pkcs8', fromBase64(body.replace(/\s+/g, '')), RSA, true, ['sign']);
}

async function publicKeyOf(privateKey: CryptoKey): Promise<Bytes> {
  const { n, e } = await crypto.subtle.exportKey('jwk', privateKey);
  const publicKey = await crypto.subtle.importKey('jwk', { kty: 'RSA', n, e }, RSA, true, ['verify']);
  return new Uint8Array(await crypto.subtle.exportKey('spki', publicKey));
}

async function crxId(publicKey: Bytes): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', publicKey)).slice(0, 16);
}

/** Chrome writes the CRX ID in hex with the letters a to p for the digits 0 to f. */
function idOf(crxId: Bytes): string {
  return Array.from(crxId, (byte) => String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15))).join('');
}

function signedPayload(signedData: Bytes, archive: Bytes): Bytes {
  return concat(bytesOf(SIGNED_PREFIX), uint32(signedData.length), signedData, archive);
}

/** A length-delimited protobuf field, the only wire type a CRX header uses. */
function field(number: number, value: Bytes): Bytes {
  return concat(varint(number * 8 + 2), varint(value.length), value);
}

function varint(value: number): Bytes {
  const bytes: number[] = [];
  for (; value >= 0x80; value = Math.floor(value / 0x80)) bytes.push((value % 0x80) | 0x80);
  bytes.push(value);
  return new Uint8Array(bytes);
}

/** The length-delimited fields of a protobuf message by field number. Others are skipped. */
function fields(message: Bytes): Map<number, Bytes[]> {
  const invalid = () => new Error('The CRX header is not valid protobuf.');
  const found = new Map<number, Bytes[]>();
  let at = 0;
  const readVarint = (): number => {
    let value = 0;
    for (let shift = 0; shift < 64 && at < message.length; shift += 7) {
      const byte = message[at++];
      value += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) return value;
    }
    throw invalid();
  };
  while (at < message.length) {
    const key = readVarint();
    const wireType = key % 8;
    if (wireType === 0) readVarint();
    else if (wireType === 1) at += 8;
    else if (wireType === 5) at += 4;
    else if (wireType === 2) {
      const length = readVarint();
      if (at + length > message.length) throw invalid();
      const number = Math.floor(key / 8);
      found.set(number, [...(found.get(number) ?? []), message.subarray(at, at + length)]);
      at += length;
    } else throw invalid();
  }
  if (at !== message.length) throw invalid();
  return found;
}

function single(message: Map<number, Bytes[]>, number: number, name: string): Bytes {
  const values = message.get(number) ?? [];
  if (values.length !== 1) throw new Error(`The CRX header has ${values.length} ${name} fields where it needs one.`);
  return values[0];
}

function concat(...parts: Bytes[]): Bytes {
  const out = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function uint32(value: number): Bytes {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, true);
  return bytes;
}

function equal(a: Bytes, b: Bytes): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/** The bytes of a string of 8-bit characters, such as ASCII text or what atob returns. */
function bytesOf(binary: string): Bytes {
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function fromBase64(base64: string): Bytes {
  return bytesOf(atob(base64));
}

function toBase64(bytes: Bytes): string {
  return btoa(String.fromCharCode(...bytes));
}
