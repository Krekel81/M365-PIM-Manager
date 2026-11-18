import { defineConfig } from 'wxt';

export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-svelte'],
  manifest: {
    name: 'M365 PIM Manager',
    description:
      'Activate Microsoft Entra PIM roles, PIM for Groups and Azure resource roles from one place.',
    permissions: [
      'storage',
      'alarms',
      'notifications',
      'tabs',
      'sidePanel',
      'declarativeNetRequestWithHostAccess',
    ],
    host_permissions: [
      'https://login.microsoftonline.com/*',
      'https://graph.microsoft.com/*',
      'https://management.azure.com/*',
    ],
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
  },
});
