import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { getToken, signIn, signOut } from '@/lib/auth/tokens';
import { envelope, type Diagnosis, type Request } from '@/lib/messaging';
import { openManagerTab } from '@/lib/manager-tab';
import { isTestNotification, notify, sendTestNotification } from '@/lib/notifications';
import {
  activateMany,
  buildInputs,
  cancelRequest,
  clearActivityAlarms,
  deactivate,
  notifyExpiry,
  refresh,
  reactivate,
  rescheduleAlarms,
  runPreset,
  runPresetSlot,
  settleInterruptedJob,
} from '@/lib/service';

async function diagnose(): Promise<Diagnosis> {
  try {
    await getToken({ interactive: false, forceRefresh: true });
    return { graph: 'Token refresh works.' };
  } catch (e) {
    return { graph: e instanceof Error ? `${e.name}: ${e.message}` : String(e) };
  }
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function handle(request: Request): Promise<unknown> {
  switch (request.type) {
    case 'signIn':
      return signIn().then(async (account) => {
        await refresh(true).catch(() => undefined);
        return account;
      });
    case 'signOut':
      return signOut().then(clearActivityAlarms);
    case 'refresh':
      return refresh(request.force);
    case 'activate':
      return activateMany(request.inputs, request.label);
    case 'quickActivate':
      return buildInputs(request.keys).then((inputs) => activateMany(inputs, request.label));
    case 'deactivate':
      return deactivate(request.key);
    case 'cancel':
      return cancelRequest(request.key);
    case 'reactivate':
      return reactivate(request.key);
    case 'runPreset':
      return runPreset(request.id);
    case 'diagnose':
      return diagnose();
    case 'openTab':
      return openManagerTab();
    case 'testNotification':
      return sendTestNotification();
    default:
      return Promise.reject(new Error(`Unknown request: ${(request as { type: string }).type}`));
  }
}

export default defineBackground(() => {
  // A job the previous service worker was running when it stopped will not finish anymore.
  void settleInterruptedJob().catch(() => undefined);

  browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse: (r: unknown) => void) => {
    // Only the extension's own pages send requests. It has no content scripts.
    if (sender.id !== browser.runtime.id || !sender.url?.startsWith(browser.runtime.getURL('/'))) return false;
    const request = message as Request;
    if (!request || typeof request !== 'object' || !('type' in request)) return false;
    void envelope(() => handle(request)).then(sendResponse);
    return true;
  });

  browser.commands.onCommand.addListener((command) => {
    const m = /^preset-(\d+)$/.exec(command);
    if (!m) return;
    void runPresetSlot(Number(m[1])).catch((e) => notify(`slot|${m[1]}`, 'Preset failed', errorMessage(e)));
  });

  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === 'poll' || alarm.name === 'refresh') {
      void refresh().catch(() => undefined);
      return;
    }
    if (alarm.name.startsWith('expiry|')) {
      void notifyExpiry(alarm.name.slice('expiry|'.length)).catch(() => undefined);
    }
  });

  browser.notifications.onClicked.addListener((id) => {
    void browser.notifications.clear(id);
    if (!isTestNotification(id)) void openManagerTab().catch(() => undefined);
  });

  browser.notifications.onButtonClicked.addListener((id, index) => {
    void browser.notifications.clear(id);
    if (!id.startsWith('expiry|') || index !== 0) return;
    // Reactivation reports its own progress and failures.
    void reactivate(id.slice('expiry|'.length)).catch(() => undefined);
  });

  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && 'settings' in changes) void rescheduleAlarms().catch(() => undefined);
  });

  browser.runtime.onInstalled.addListener((details) => {
    void browser.alarms.create('refresh', { periodInMinutes: 15 });
    // Versions before the manager tab remembered the size of their own window.
    if (details.reason === 'update') void browser.storage.local.remove('windowBounds').catch(() => undefined);
  });
  browser.runtime.onStartup.addListener(() => {
    void browser.alarms.create('refresh', { periodInMinutes: 15 });
  });
});
