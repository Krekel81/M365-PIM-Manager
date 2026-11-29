import { describe, expect, it } from 'vitest';
import { crxFile, extensionId, manifestKey, packCrx, readCrx, updateManifest, type Bytes } from '../scripts/crx';

/**
 * A one-file extension that Microsoft Edge 158 packed with --pack-extension, signed with a key made
 * for the occasion and deleted afterwards. Signing its zip again with that key gave this exact file.
 */
const EDGE_CRX = bytes(`
Q3IyNAMAAABFAgAAEqwECqYCMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAnVDCKEyds2CTdr2WHPRRUBeApyAjoV0T
YUaYI1nzcx90pAcZRS4Km1sG9aH2nhmlfYNyTXTLDHmLkRlbXUrFccW+qdWWSEIL98CU1064wfxGGT5H8azFMbju7yw75VWOzx8l
WQHV6IpjnRmbVR+cS1DKEjNQ8soEClR/KevNisUnRECfIeCUA13sUsXSdeCQ9YCxZmXiVO9teoFccgNOonfsgyyWA5CLAxKqXa9T
UW/JJqecCEND64XjTeMl6CicYDGwcgpQY2iWmeU8oRANnjIPdjO5/cNEj9Plvitt9vweMbbV6p+9HtcwLExBaaAIpf/pc6Of5aaH
Y1K1wMh6kQIDAQABEoACD7KoI5OntRQAUwzKeMq48uPNsQ4yxDSeYUWfgJUv1uc5YQvNFgqjzIxsWdKRspUKDLkfRicMXAtcVr1e
t73fEnCvPCSe8G5oYcrHhLTDZNWRwVqCCThficQv/2iLS4cK2bSwWsS4qLpGYSjrxRvygkgR/EwNgIcSx9AaMuQ3luxzKHmT7Gd7
g18QjYxU5/j5m4AzMo4ehoOaQx4/aVXyfRy9oCbt9woj6XlABMbt6mmAvDTD1fv47MjZBJylbXpHFqKqMOZnok8maJOZShWmpJ2W
CjpTywXm/kKj/d5XK85Bn5Fpmtq9O9wUSsymKaQryCX+NhBjveFSQP8c7zpYOoLxBBIKECktJ7qhOUIGz8HEtO9vYC1QSwMELQAA
CAgA03V9XSpjXmM3AAAAPAAAAA0AFABtYW5pZmVzdC5qc29uAQAQAAAAAAAAAAAAAAAAAAAAAACrVspNzMtMSy0uiS9LLSrOzM9T
sjLWUcpLzE1VslJyDopQSMusKCktSlXSUYIrUDLUM1Cq5QIAUEsBAgAAFAAACAgA03V9XSpjXmM3AAAAPAAAAA0AAAAAAAAAAQAA
AAAAAAAAAG1hbmlmZXN0Lmpzb25QSwUGAAAAAAEAAQA7AAAAdgAAAAAA
`);
const EDGE_ID = 'cjcnchlkkbdjecagmpmbmeleopgpgacn';

/** The bytes of a string of 8-bit characters. */
function binary(text: string): Bytes {
  return Uint8Array.from(text, (char) => char.charCodeAt(0));
}

function bytes(base64: string): Bytes {
  return binary(atob(base64.replace(/\s+/g, '')));
}

function join(...parts: Bytes[]): Bytes {
  return Uint8Array.from(parts.flatMap((part) => [...part]));
}

async function newKey(): Promise<{ pem: string; privateKey: CryptoKey }> {
  const { privateKey } = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', privateKey));
  const base64 = btoa(String.fromCharCode(...der)).replace(/.{64}/g, '$&\n');
  return { pem: `-----BEGIN PRIVATE KEY-----\n${base64}\n-----END PRIVATE KEY-----\n`, privateKey };
}

describe('CRX', () => {
  it('reads and verifies a CRX that Edge packed', async () => {
    const crx = await readCrx(EDGE_CRX);
    expect(crx.id).toBe(EDGE_ID);
    expect(await extensionId(crx.publicKey)).toBe(EDGE_ID);
    expect(String.fromCharCode(...crx.archive.subarray(0, 4))).toBe('PK\x03\x04');
  });

  it('lays the file out byte for byte as Edge does', async () => {
    expect(crxFile(await readCrx(EDGE_CRX))).toEqual(EDGE_CRX);
  });

  it('signs a zip so that it reads back with the ID of the key', async () => {
    const { pem } = await newKey();
    const { archive } = await readCrx(EDGE_CRX);
    const crx = await packCrx(archive, pem);
    const read = await readCrx(crx);
    expect(read.archive).toEqual(archive);
    expect(read.id).toBe(await extensionId(await manifestKey(pem)));
    expect(read.id).not.toBe(EDGE_ID);
    // RSASSA-PKCS1-v1_5 signatures are deterministic, so the same zip and key give the same file.
    expect(await packCrx(archive, pem)).toEqual(crx);
  });

  it('rejects a CRX whose contents changed after signing', async () => {
    const crx = EDGE_CRX.slice();
    crx[crx.length - 30] ^= 1;
    await expect(readCrx(crx)).rejects.toThrow('A signature in the CRX does not match its contents.');
  });

  it('rejects a CRX that a key signed for an ID other than its own', async () => {
    const { pem, privateKey } = await newKey();
    const { signedData, archive } = await readCrx(EDGE_CRX);
    const { publicKey } = await readCrx(await packCrx(archive, pem));
    const length = new Uint8Array(4);
    new DataView(length.buffer).setUint32(0, signedData.length, true);
    const payload = join(binary('CRX3 SignedData\x00'), length, signedData, archive);
    const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, payload));
    // The signature matches, but the key is not the one Edge's ID belongs to.
    await expect(readCrx(crxFile({ publicKey, signature, signedData, archive }))).rejects.toThrow(
      'No signature in the CRX comes from the key that its ID belongs to.',
    );
  });

  it('rejects files that are not CRX3', async () => {
    const { archive } = await readCrx(EDGE_CRX);
    await expect(readCrx(archive)).rejects.toThrow('This is not a CRX file.');
    const crx2 = EDGE_CRX.slice();
    crx2[4] = 2;
    await expect(readCrx(crx2)).rejects.toThrow('This is not a CRX3 file.');
    await expect(readCrx(EDGE_CRX.slice(0, 100))).rejects.toThrow('The CRX header runs past the end of the file.');
  });

  it('asks for the signing key in PKCS#8, as Chrome and Edge write it', async () => {
    const pkcs1 = '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA\n-----END RSA PRIVATE KEY-----\n';
    await expect(manifestKey(pkcs1)).rejects.toThrow('PKCS#8');
  });
});

describe('update manifest', () => {
  it('tells the browser where a version of the extension is', () => {
    expect(updateManifest({ id: EDGE_ID, version: '1.2.0', codebase: 'https://example.com/ext-1.2.0.crx' })).toBe(
      [
        "<?xml version='1.0' encoding='UTF-8'?>",
        "<gupdate xmlns='http://www.google.com/update2/response' protocol='2.0'>",
        `  <app appid='${EDGE_ID}'>`,
        "    <updatecheck codebase='https://example.com/ext-1.2.0.crx' version='1.2.0' />",
        '  </app>',
        '</gupdate>',
        '',
      ].join('\n'),
    );
  });

  it('escapes what XML would read as markup', () => {
    const xml = updateManifest({ id: EDGE_ID, version: '1.2.0', codebase: `https://example.com/?a=1&b='<x>"` });
    expect(xml).toContain("codebase='https://example.com/?a=1&amp;b=&apos;&lt;x&gt;&quot;'");
  });
});
