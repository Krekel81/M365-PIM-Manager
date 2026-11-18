import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { getToken, signIn, signOut } from '@/lib/auth/tokens';
import { envelope, type Diagnosis, type Request } from '@/lib/messaging';
import { openAppWindow, rememberBounds } from '@/lib/app-window';
import {
  activateMany,
  buildInputs,
  cancelRequest,
  deactivate,
  notify,
  refresh,
  reactivate,
  runPreset,
  runPresetSlot,
} from '@/lib/service';

async function diagnose(): Promise<Diagnosis> {
  try {
    await getToken({ interactive: false, forceRefresh: true });
    return { graph: 'Token refresh works.' };
  } catch (e) {
    return { graph: e instanceof Error ? `${e.name}: ${e.message}` : String(e) };
  }
}

function handle(request: Request): Promise<unknown> {
  switch (request.type) {
    case 'signIn':
      return signIn().then(async (account) => {
        await refresh(true).catch(() => undefined);
        return account;
      });
    case 'signOut':
      return signOut();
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
    case 'openWindow':
      return openAppWindow();
  }
}

export default defineBackground(() => {
  browser.runtime.onMessage.addListener((message: unknown, _sender, sendResponse: (r: unknown) => void) => {
    const request = message as Request;
    if (!request || typeof request !== 'object' || !('type' in request)) return false;
    void envelope(() => handle(request)).then(sendResponse);
    return true;
  });

  browser.commands.onCommand.addListener((command) => {
    const m = /^preset-(\d+)$/.exec(command);
    if (m) void runPresetSlot(Number(m[1])).catch((e) => notify('slot-error', 'Preset failed', String(e?.message ?? e)));
  });

  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === 'poll' || alarm.name === 'refresh') {
      void refresh().catch(() => undefined);
      return;
    }
    if (alarm.name.startsWith('expiry|')) {
      const key = alarm.name.slice('expiry|'.length);
      void (async () => {
        const snapshot = (await browser.storage.local.get('snapshot')).snapshot as
          | { items: { key: string; name: string }[] }
          | undefined;
        const name = snapshot?.items.find((i) => i.key === key)?.name ?? 'An activation';
        await notify(`expiry|${key}`, 'Activation ending soon', `${name} expires soon.`, [{ title: 'Reactivate' }, { title: 'Dismiss' }]);
      })();
    }
  });

  browser.notifications.onButtonClicked.addListener((id, index) => {
    void browser.notifications.clear(id);
    if (!id.startsWith('expiry|') || index !== 0) return;
    const key = id.slice('expiry|'.length);
    void reactivate(key).catch((e) => notify(`reactivate-error|${key}`, 'Reactivate failed', String(e?.message ?? e)));
  });

  browser.windows.onBoundsChanged.addListener((win) => void rememberBounds(win).catch(() => undefined));

  browser.runtime.onInstalled.addListener(() => {
    browser.alarms.create('refresh', { periodInMinutes: 15 });
  });
  browser.runtime.onStartup.addListener(() => {
    browser.alarms.create('refresh', { periodInMinutes: 15 });
  });
});
