import { browser } from 'wxt/browser';

export interface PopupSize {
  width: number;
  height: number;
}

/** Chrome and Edge cap extension popups at 800 x 600 pixels. */
export const POPUP_MIN: PopupSize = { width: 380, height: 360 };
export const POPUP_MAX: PopupSize = { width: 800, height: 600 };
export const POPUP_DEFAULT: PopupSize = { width: 560, height: 600 };

const KEY = 'popupSize';

export function clampPopupSize(size: Partial<PopupSize> | undefined): PopupSize {
  const fit = (value: number | undefined, min: number, max: number, fallback: number) =>
    Number.isFinite(value) ? Math.round(Math.min(max, Math.max(min, value!))) : fallback;
  return {
    width: fit(size?.width, POPUP_MIN.width, POPUP_MAX.width, POPUP_DEFAULT.width),
    height: fit(size?.height, POPUP_MIN.height, POPUP_MAX.height, POPUP_DEFAULT.height),
  };
}

/** Stored per device in local storage, because screens differ between devices. */
export async function loadPopupSize(): Promise<PopupSize> {
  const raw = (await browser.storage.local.get(KEY))[KEY] as Partial<PopupSize> | undefined;
  return clampPopupSize(raw);
}

export async function savePopupSize(size: PopupSize): Promise<void> {
  await browser.storage.local.set({ [KEY]: clampPopupSize(size) });
}
