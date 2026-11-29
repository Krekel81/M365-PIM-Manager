import { describe, expect, it } from 'vitest';
import type { ConfigEnv, UserManifest, UserManifestFn } from 'wxt';
import { GRAPH } from '@/lib/api/http';
import { TOKEN_URL_FILTER } from '@/lib/auth/origin-rule';
import { NATIVE_CLIENT_REDIRECT } from '@/lib/settings';
import { extensionId } from '../scripts/crx';
import config, { extensionPagesCsp, RELEASE_KEY, UPDATE_URL } from '../wxt.config';

function manifest(command: ConfigEnv['command'] = 'build'): UserManifest {
  const build = config.manifest as UserManifestFn;
  const env: ConfigEnv = { command, mode: command === 'serve' ? 'development' : 'production', browser: 'chrome', manifestVersion: 3 };
  return build(env) as UserManifest;
}

const pagesCsp = (command: ConfigEnv['command'] = 'build') => manifest(command).content_security_policy?.extension_pages ?? '';

/** The policy as a map from each directive to its sources. */
function directives(csp: string): Record<string, string[]> {
  return Object.fromEntries(
    csp
      .split(';')
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => {
        const [name, ...sources] = d.split(/\s+/);
        return [name, sources];
      }),
  );
}

describe('manifest', () => {
  it('carries the M365 PIM Manager name everywhere the browser shows it', () => {
    const m = manifest();
    expect(m.name).toBe('M365 PIM Manager');
    expect(m.action?.default_title).toBe('M365 PIM Manager');
    expect(m.commands?._execute_action?.description).toBe('Open M365 PIM Manager');
    // The Chrome Web Store and Edge Add-ons cut longer descriptions.
    expect(m.description?.length).toBeLessThanOrEqual(132);
  });

  it('asks for the fewest permissions that do the job', () => {
    const m = manifest();
    expect(m.permissions).toEqual(['storage', 'alarms', 'notifications', 'sidePanel', 'declarativeNetRequestWithHostAccess']);
    for (const broad of ['tabs', 'scripting', 'webRequest', 'cookies', 'identity', 'history', 'downloads', 'declarativeNetRequest']) {
      expect(m.permissions).not.toContain(broad);
    }
    expect(m.host_permissions).toEqual(['https://login.microsoftonline.com/*', 'https://graph.microsoft.com/*']);
    expect(m.optional_permissions).toBeUndefined();
    expect(m.optional_host_permissions).toBeUndefined();
  });

  it('injects nothing into web pages and lets no web page or extension talk to it', () => {
    const m = manifest() as Record<string, unknown>;
    expect(m.content_scripts).toBeUndefined();
    expect(m.web_accessible_resources).toBeUndefined();
    expect(m.externally_connectable).toBeUndefined();
  });

  it('needs a browser version with the APIs it uses', () => {
    expect(manifest().minimum_chrome_version).toBe('116');
  });

  it('binds the popup and the first three preset slots to keys and lists ten slots', () => {
    const commands = manifest().commands ?? {};
    expect(commands._execute_action?.suggested_key).toEqual({ default: 'Alt+Shift+P' });
    for (let slot = 1; slot <= 10; slot++) {
      const command = commands[`preset-${slot}`];
      expect(command?.description).toBe(`Run preset slot ${slot}`);
      expect(command?.suggested_key).toEqual(slot <= 3 ? { default: `Alt+Shift+${slot}` } : undefined);
    }
    expect(Object.keys(commands)).toHaveLength(11);
  });

  it('can reach and read every Microsoft URL the code uses', () => {
    const m = manifest();
    const connect = directives(pagesCsp())['connect-src'];
    // A host permission such as https://graph.microsoft.com/* covers every path on that origin.
    const covered = (url: string) => (m.host_permissions ?? []).some((p) => url.startsWith(p.replace(/\*$/, '')));
    const tokenEndpoint = TOKEN_URL_FILTER.replace(/^\|/, '').replace(/\|$/, '').replace('*', 'organizations');
    for (const url of [`${GRAPH}/me`, tokenEndpoint, NATIVE_CLIENT_REDIRECT]) {
      expect(covered(url)).toBe(true);
      expect(connect).toContain(new URL(url).origin);
    }
  });

  it('builds the same manifest for both browsers', () => {
    const edge = (config.manifest as UserManifestFn)({ command: 'build', mode: 'production', browser: 'edge', manifestVersion: 3 });
    expect(edge).toEqual(manifest());
  });
});

describe('release build', () => {
  it('has the fixed extension ID that Intune policies name', async () => {
    expect(await extensionId(RELEASE_KEY)).toBe('nhmmmjgfpiohelgiopgbocaeaknhlpen');
  });

  it('updates itself from the latest GitHub release', () => {
    expect(UPDATE_URL).toBe('https://github.com/Krekel81/M365-PIM-Manager/releases/latest/download/updates.xml');
  });

  it('leaves the key and update URL to release builds', () => {
    // Without the key a build from source gets an ID of its own, so it can sit next to a release.
    for (const other of [manifest(), manifest('serve')]) {
      expect(other.key).toBeUndefined();
      expect(other.update_url).toBeUndefined();
    }
  });
});

describe('content security policy', () => {
  it('only runs scripts of the extension and only connects to Microsoft', () => {
    const csp = directives(pagesCsp());
    expect(csp).toEqual({
      'default-src': ["'self'"],
      'script-src': ["'self'"],
      'object-src': ["'none'"],
      'base-uri': ["'none'"],
      'form-action': ["'none'"],
      'connect-src': ["'self'", 'https://login.microsoftonline.com', 'https://graph.microsoft.com'],
      'img-src': ["'self'"],
      'style-src': ["'self'", "'unsafe-inline'"],
    });
  });

  it('never allows eval or code from elsewhere', () => {
    const csp = pagesCsp();
    expect(csp).not.toMatch(/unsafe-eval|localhost|http:|data:|blob:|\*/);
    expect(directives(csp)['script-src']).not.toContain("'unsafe-inline'");
  });

  it('lets the dev server in only while serving', () => {
    const dev = directives(pagesCsp('serve'));
    expect(dev['connect-src']).toEqual(["'self'", 'https://login.microsoftonline.com', 'https://graph.microsoft.com', 'http://localhost:*', 'ws://localhost:*']);
    expect(dev['img-src']).toEqual(["'self'", 'http://localhost:*', 'ws://localhost:*']);
    // WXT adds the dev server to script-src itself.
    expect(dev['script-src']).toEqual(["'self'"]);
    expect(pagesCsp('serve')).toBe(extensionPagesCsp(true));
    expect(pagesCsp('build')).toBe(extensionPagesCsp());
  });

  it('is well formed, with each directive once', () => {
    for (const csp of [extensionPagesCsp(), extensionPagesCsp(true)]) {
      expect(csp.endsWith(';')).toBe(true);
      expect(csp).not.toMatch(/;;|\s;|\s{2}/);
      const names = csp
        .split(';')
        .map((d) => d.trim())
        .filter(Boolean)
        .map((d) => d.split(' ')[0]);
      expect(new Set(names).size).toBe(names.length);
    }
  });
});
