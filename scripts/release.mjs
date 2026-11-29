// Builds and signs the extension for installs outside the browser stores.
//   node scripts/release.mjs build   builds and zips it for production, with RELEASE_KEY and
//                                    UPDATE_URL from wxt.config.ts added to its manifest.
//   node scripts/release.mjs sign    signs that zip and writes to .output/release:
//     - m365-pim-manager-<version>.zip, the extension to load unpacked,
//     - m365-pim-manager-<version>.crx, the same zip signed, for installs by policy,
//     - updates.xml, where those installs look for a new version,
//   and the text for the GitHub release to .output/release-notes.md.
// Without a command it does both, as `npm run release` does. Signing takes the private key from
// --key <file> or the CRX_PRIVATE_KEY environment variable. It needs nothing from node_modules, so
// the release workflow signs in a job that never installs the dependencies.
// Node runs the TypeScript it imports by stripping the types, which needs Node 22.18 or later.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { extensionId, manifestKey, packCrx, readCrx, updateManifest } from './crx.ts';

const root = new URL('../', import.meta.url);
const output = new URL('.output/', root);

try {
  const { values, positionals } = parseArgs({ options: { key: { type: 'string' } }, allowPositionals: true });
  const [command, ...extra] = positionals;
  if (extra.length > 0 || (command !== undefined && command !== 'build' && command !== 'sign')) {
    throw new Error('Usage: node scripts/release.mjs [build | sign] [--key <file>]');
  }
  if (command !== 'sign') await build();
  if (command !== 'build') await sign(values.key);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}

async function build() {
  const { zip } = await import('wxt');
  const { RELEASE_KEY, UPDATE_URL } = await import('../wxt.config.ts');
  // The production build, so not a WXT mode of its own, which would also switch on WXT's console
  // logging. Its own folder and zip name leave the regular build alone.
  await zip({
    root: fileURLToPath(root),
    outDirTemplate: '{{browser}}-mv{{manifestVersion}}-release',
    zip: { artifactTemplate: '{{name}}-{{packageVersion}}-{{browser}}-release.zip' },
    manifest: { key: RELEASE_KEY, update_url: UPDATE_URL },
  });
}

/** @param {string | undefined} keyFile */
async function sign(keyFile) {
  const pkg = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
  const manifest = JSON.parse(await readBuild('chrome-mv3-release/manifest.json', 'utf8'));
  if (!manifest.key || !manifest.update_url) throw new Error('This is not a release build. Build one with `node scripts/release.mjs build`.');
  const { version } = manifest;
  if (version !== pkg.version) {
    throw new Error(`The manifest has version ${version} where package.json has ${pkg.version}. Chrome and Edge want one to four numbers, such as 1.2.0.`);
  }

  const pem = keyFile ? await readFile(keyFile, 'utf8') : process.env.CRX_PRIVATE_KEY;
  if (!pem) throw new Error('Give the private signing key with --key <file> or in the CRX_PRIVATE_KEY environment variable.');
  if ((await manifestKey(pem)) !== manifest.key) throw new Error('This private key does not belong to RELEASE_KEY in wxt.config.ts.');

  const archive = new Uint8Array(await readBuild(`${pkg.name}-${version}-chrome-release.zip`));
  const crx = await packCrx(archive, pem);
  const id = await extensionId(manifest.key);
  // Read it back the way the browser will.
  const signed = await readCrx(crx);
  if (signed.id !== id || Buffer.compare(signed.archive, archive) !== 0) throw new Error('The signed CRX does not read back as the build.');

  // update_url is <releases>/latest/download/updates.xml, and every release keeps its files in
  // <releases>/download/<tag>/.
  const releases = manifest.update_url.replace(/\/latest\/download\/updates\.xml$/, '');
  const name = `${pkg.name}-${version}`;
  const dir = new URL('release/', output);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir);
  await writeFile(new URL(`${name}.zip`, dir), archive);
  await writeFile(new URL(`${name}.crx`, dir), crx);
  await writeFile(new URL('updates.xml', dir), updateManifest({ id, version, codebase: `${releases}/download/v${version}/${name}.crx` }));
  const readme = releases.replace(/\/releases$/, '');
  const notes = [
    `Extension ID: \`${id}\``,
    '',
    `- **${name}.zip**: unzip it and load the folder unpacked in Chrome or Edge. See [Install from a release](${readme}#install-from-a-release).`,
    `- **${name}.crx** and **updates.xml**: install it on managed devices with Intune or Group Policy, with the update URL \`${manifest.update_url}\`. These installs update themselves. See [Deploy with Intune](${readme}#deploy-with-intune).`,
    '',
  ];
  await writeFile(new URL('release-notes.md', output), notes.join('\n'));
  console.log(`Signed ${name} as ${id}: .output/release has ${name}.zip, ${name}.crx and updates.xml.`);
}

/**
 * A file of the release build in .output.
 * @param {string} path
 * @param {BufferEncoding} [encoding]
 */
async function readBuild(path, encoding) {
  try {
    return await readFile(new URL(path, output), encoding);
  } catch (error) {
    if (error?.code === 'ENOENT') throw new Error(`.output/${path} is missing. Build the release first with \`node scripts/release.mjs build\`.`);
    throw error;
  }
}
