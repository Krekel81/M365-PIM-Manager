import { browser } from 'wxt/browser';

/** The extension UI in its own resizable window, for when the popup's 800 x 600 limit is too small. */
export const APP_WINDOW_PAGE = '/app-window.html';

export interface WindowBounds {
  left?: number;
  top?: number;
  width: number;
  height: number;
}

export const WINDOW_MIN = { width: 380, height: 360 };
export const WINDOW_DEFAULT: WindowBounds = { width: 600, height: 820 };

const BOUNDS_KEY = 'windowBounds';
const ID_KEY = 'appWindowId';

export function sanitizeBounds(raw: Partial<WindowBounds> | undefined): WindowBounds {
  const whole = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : undefined);
  const width = whole(raw?.width);
  const height = whole(raw?.height);
  const out: WindowBounds = {
    width: Math.max(WINDOW_MIN.width, width ?? WINDOW_DEFAULT.width),
    height: Math.max(WINDOW_MIN.height, height ?? WINDOW_DEFAULT.height),
  };
  const left = whole(raw?.left);
  const top = whole(raw?.top);
  if (left !== undefined && top !== undefined) {
    out.left = left;
    out.top = top;
  }
  return out;
}

async function openWindowId(): Promise<number | undefined> {
  const id = (await browser.storage.session.get(ID_KEY))[ID_KEY] as number | undefined;
  if (id === undefined) return undefined;
  try {
    await browser.windows.get(id);
    return id;
  } catch {
    return undefined;
  }
}

/** Focuses the app window when it is already open, otherwise opens it with the last size and position. */
export async function openAppWindow(): Promise<void> {
  const existing = await openWindowId();
  if (existing !== undefined) {
    await browser.windows.update(existing, { focused: true, state: 'normal' });
    return;
  }
  const bounds = sanitizeBounds((await browser.storage.local.get(BOUNDS_KEY))[BOUNDS_KEY] as Partial<WindowBounds>);
  const created = await browser.windows.create({ url: browser.runtime.getURL(APP_WINDOW_PAGE), type: 'popup', focused: true, ...bounds });
  if (created?.id !== undefined) await browser.storage.session.set({ [ID_KEY]: created.id });
}

/** Called from the background when any window moves or resizes. Saves the bounds of the app window only. */
export async function rememberBounds(win: { id?: number; left?: number; top?: number; width?: number; height?: number }): Promise<void> {
  if (win.id === undefined || win.width === undefined || win.height === undefined) return;
  const id = (await browser.storage.session.get(ID_KEY))[ID_KEY] as number | undefined;
  if (id !== win.id) return;
  await browser.storage.local.set({ [BOUNDS_KEY]: sanitizeBounds(win) });
}
