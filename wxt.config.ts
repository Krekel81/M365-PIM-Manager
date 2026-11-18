import { defineConfig } from 'wxt';

/** The only hosts the extension talks to: Microsoft sign-in and Microsoft Graph. */
const MICROSOFT = ['https://login.microsoftonline.com', 'https://graph.microsoft.com'];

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
