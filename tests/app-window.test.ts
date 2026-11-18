import { beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => {
  const store = (data: Record<string, unknown>) => ({
    data,
    async get(key: string) {
      return key in data ? { [key]: data[key] } : {};
    },
    async set(obj: Record<string, unknown>) {
      Object.assign(data, obj);
    },
  });
  const windows = new Map<number, { id: number }>();
  return {
    windows,
    browser: {
      storage: { local: store({}), session: store({}) },
      runtime: { getURL: (p: string) => `chrome-extension://test${p}` },
      windows: {
        get: vi.fn(async (id: number) => {
          if (!windows.has(id)) throw new Error('No window');
          return windows.get(id);
        }),
        update: vi.fn(async () => ({})),
        create: vi.fn(async () => {
          const w = { id: 42 };
          windows.set(w.id, w);
          return w;
        }),
      },
    },
  };
});

vi.mock('wxt/browser', () => ({ browser: fake.browser }));

import { openAppWindow, rememberBounds, sanitizeBounds, WINDOW_DEFAULT, WINDOW_MIN } from '../src/lib/app-window';

describe('sanitizeBounds', () => {
  it('uses the default size and lets the browser place a new window', () => {
    expect(sanitizeBounds(undefined)).toEqual(WINDOW_DEFAULT);
  });

  it('keeps a saved size and position', () => {
    expect(sanitizeBounds({ left: -1200, top: 40, width: 700, height: 1100 })).toEqual({ left: -1200, top: 40, width: 700, height: 1100 });
  });

  it('never goes below the minimum size', () => {
    expect(sanitizeBounds({ width: 50, height: 50 })).toEqual(WINDOW_MIN);
  });

  it('drops a position that is only half there', () => {
    expect(sanitizeBounds({ left: 10, width: 600, height: 800 })).toEqual({ width: 600, height: 800 });
  });
});

describe('app window', () => {
  beforeEach(() => {
    fake.windows.clear();
    for (const area of [fake.browser.storage.local, fake.browser.storage.session]) {
      for (const k of Object.keys(area.data)) delete area.data[k];
    }
    vi.clearAllMocks();
  });

  it('opens a popup window with the default size the first time', async () => {
    await openAppWindow();
    expect(fake.browser.windows.create).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'chrome-extension://test/app-window.html', type: 'popup', ...WINDOW_DEFAULT }),
    );
    expect(fake.browser.storage.session.data.appWindowId).toBe(42);
  });

  it('focuses the window instead of opening a second one', async () => {
    await openAppWindow();
    await openAppWindow();
    expect(fake.browser.windows.create).toHaveBeenCalledTimes(1);
    expect(fake.browser.windows.update).toHaveBeenCalledWith(42, { focused: true, state: 'normal' });
  });

  it('remembers the size and position of its own window only', async () => {
    await openAppWindow();
    await rememberBounds({ id: 7, left: 1, top: 1, width: 900, height: 900 });
    expect(fake.browser.storage.local.data.windowBounds).toBeUndefined();
    await rememberBounds({ id: 42, left: 100, top: 50, width: 700, height: 1000 });
    expect(fake.browser.storage.local.data.windowBounds).toEqual({ left: 100, top: 50, width: 700, height: 1000 });
  });

  it('reopens with the remembered bounds after the window was closed', async () => {
    await openAppWindow();
    await rememberBounds({ id: 42, left: 100, top: 50, width: 700, height: 1000 });
    fake.windows.clear();
    await openAppWindow();
    expect(fake.browser.windows.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ left: 100, top: 50, width: 700, height: 1000 }),
    );
  });
});

describe('app window edge cases', () => {
  beforeEach(() => {
    fake.windows.clear();
    for (const area of [fake.browser.storage.local, fake.browser.storage.session]) {
      for (const k of Object.keys(area.data)) delete area.data[k];
    }
    vi.clearAllMocks();
  });

  it('rounds and ignores values that are not numbers', () => {
    expect(sanitizeBounds({ left: 1.6, top: Number.NaN, width: 700.4, height: '800' as unknown as number })).toEqual({
      width: 700,
      height: WINDOW_DEFAULT.height,
    });
  });

  it('opens a new window when the remembered one was closed', async () => {
    fake.browser.storage.session.data.appWindowId = 7;
    await openAppWindow();
    expect(fake.browser.windows.update).not.toHaveBeenCalled();
    expect(fake.browser.windows.create).toHaveBeenCalledTimes(1);
    expect(fake.browser.storage.session.data.appWindowId).toBe(42);
  });

  it('ignores bounds events without an id or a size, and before a window was opened', async () => {
    await rememberBounds({ id: 42, width: 700, height: 900 });
    await openAppWindow();
    await rememberBounds({ width: 700, height: 900 });
    await rememberBounds({ id: 42, height: 900 });
    await rememberBounds({ id: 42, width: 700 });
    expect(fake.browser.storage.local.data.windowBounds).toBeUndefined();
  });

  it('stores bounds no smaller than the minimum size', async () => {
    await openAppWindow();
    await rememberBounds({ id: 42, left: 5.4, top: 6.6, width: 100, height: 100 });
    expect(fake.browser.storage.local.data.windowBounds).toEqual({ left: 5, top: 7, width: WINDOW_MIN.width, height: WINDOW_MIN.height });
  });

  it('does not remember a window the browser did not return', async () => {
    fake.browser.windows.create.mockResolvedValueOnce(undefined as never);
    await openAppWindow();
    expect(fake.browser.storage.session.data.appWindowId).toBeUndefined();
  });
});
