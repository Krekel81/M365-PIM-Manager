import { defineConfig } from 'wxt';

/** The only hosts the extension talks to: Microsoft sign-in and Microsoft Graph. */
const MICROSOFT = ['https://login.microsoftonline.com', 'https://graph.microsoft.com'];

/**
 * What a release build adds to the production manifest. scripts/release.mjs builds and signs it for
 * installs outside the browser stores. The key is the public half of the signing key and fixes the
 * extension ID, and the update URL points at the latest GitHub release. The private key is only in
 * the CRX_PRIVATE_KEY secret.
 */
export const RELEASE_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAr7vl36A2VXrwsnTYPCKHVNrF5A9n4O0fkiw5Oj6PgoPa9UDQvnP2/epBIMYIqwdDNFhsQ7YkS5Ma/qFWDIZAjNgp40cWkCmHw34dSVQUwS2aNcVRPZxk5E4H/2p5ZQnXQOh0jT16Nx64mN6cHURbM8SWRkxhCqLVZOVytnm9UXmK41+9hPwoBq39DGcEggAAiZGo8K9uug+Y92FSjOckq18bDmjyeUBZ9zXv70iyeYaakDJdhe8wrM5cgxDdFOVy8VCcybwfKR7Qsf/pOyjAxyxm0NPeUMBG1BZcIjNk4DGi5KXH6+QFP/KP0MeaESfbyrOHG38+azHrl3X0AEcAlQIDAQAB';
export const UPDATE_URL = 'https://github.com/Krekel81/M365-PIM-Manager/releases/latest/download/updates.xml';

/**
 * Policy for the extension pages and the service worker. Scripts only come from the extension and
 * requests only go to Microsoft, so injected markup could neither run code nor send a token
 * anywhere else. The dev server also needs its own origin, which WXT adds to script-src itself.
 */
export function extensionPagesCsp(dev = false): string {
  const local = dev ? ['http://localhost:*', 'ws://localhost:*'] : [];
  const directives = [
    ["default-src 'self'"],
    ["script-src 'self'"],
    ["object-src 'none'"],
    ["base-uri 'none'"],
    ["form-action 'none'"],
    ["connect-src 'self'", ...MICROSOFT, ...local],
    ["img-src 'self'", ...local],
    ["style-src 'self' 'unsafe-inline'", ...local],
  ];
  return `${directives.map((d) => d.join(' ')).join('; ')};`;
}

export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-svelte'],
  manifest: ({ command }) => ({
    name: 'M365 PIM Manager',
    description: 'Activate Microsoft Entra PIM roles and PIM for Groups from one place.',
    // runtime.getContexts and sidePanel.open need Chrome 116.
    minimum_chrome_version: '116',
    // No "tabs": the sign-in window redirects to the Microsoft login host, whose URLs the host
    // permission already lets the extension read.
    permissions: ['storage', 'alarms', 'notifications', 'sidePanel', 'declarativeNetRequestWithHostAccess'],
    host_permissions: MICROSOFT.map((host) => `${host}/*`),
    content_security_policy: { extension_pages: extensionPagesCsp(command === 'serve') },
    action: {
      default_title: 'M365 PIM Manager',
    },
    commands: {
      _execute_action: {
        suggested_key: { default: 'Alt+Shift+P' },
        description: 'Open M365 PIM Manager',
      },
      'preset-1': { suggested_key: { default: 'Alt+Shift+1' }, description: 'Run preset slot 1' },
      'preset-2': { suggested_key: { default: 'Alt+Shift+2' }, description: 'Run preset slot 2' },
      'preset-3': { suggested_key: { default: 'Alt+Shift+3' }, description: 'Run preset slot 3' },
      'preset-4': { description: 'Run preset slot 4' },
      'preset-5': { description: 'Run preset slot 5' },
      'preset-6': { description: 'Run preset slot 6' },
      'preset-7': { description: 'Run preset slot 7' },
      'preset-8': { description: 'Run preset slot 8' },
      'preset-9': { description: 'Run preset slot 9' },
      'preset-10': { description: 'Run preset slot 10' },
    },
  }),
});
