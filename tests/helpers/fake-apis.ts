/**
 * Fakes for the extension APIs that WXT's fake browser does not implement. They throw "not
 * implemented" otherwise. Installed fresh before every test by tests/setup.ts.
 */
import { vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';

type Listener = (...args: any[]) => unknown;

export function fakeEvent<L extends Listener = Listener>() {
  const listeners: L[] = [];
  return {
    addListener(l: L) {
      listeners.push(l);
    },
    removeListener(l: L) {
      const i = listeners.indexOf(l);
      if (i >= 0) listeners.splice(i, 1);
    },
    hasListener: (l: L) => listeners.includes(l),
    hasListeners: () => listeners.length > 0,
    trigger: (...args: Parameters<L>) => Promise.all(listeners.map((l) => l(...args))),
  };
}

function createFakes() {
  return {
    onCommand: fakeEvent<(command: string) => unknown>(),
    getAllCommands: vi.fn(async (): Promise<{ name?: string; shortcut?: string; description?: string }[]> => []),
    onBoundsChanged: fakeEvent<(win: { id?: number; left?: number; top?: number; width?: number; height?: number }) => unknown>(),
    getPermissionLevel: vi.fn(async (): Promise<string> => 'granted'),
    updateSessionRules: vi.fn(async (_options: unknown) => undefined),
    getSessionRules: vi.fn(async (): Promise<unknown[]> => []),
    openSidePanel: vi.fn(async (_options: unknown) => undefined),
    getPlatformInfo: vi.fn(async () => ({ os: 'win', arch: 'x86-64', nacl_arch: 'x86-64' })),
  };
}

let current = createFakes();

/** The fakes installed for the running test. */
export function fakes(): ReturnType<typeof createFakes> {
  return current;
}

export function installFakeApis(): void {
  current = createFakes();
  const b = fakeBrowser as any;
  b.commands = { onCommand: current.onCommand, getAll: current.getAllCommands };
  b.windows.onBoundsChanged = current.onBoundsChanged;
  b.notifications.getPermissionLevel = current.getPermissionLevel;
  b.declarativeNetRequest = {
    ...b.declarativeNetRequest,
    updateSessionRules: current.updateSessionRules,
    getSessionRules: current.getSessionRules,
  };
  b.sidePanel = { ...b.sidePanel, open: current.openSidePanel };
  b.runtime.getPlatformInfo = current.getPlatformInfo;
}
