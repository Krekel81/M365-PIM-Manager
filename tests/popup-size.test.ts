import { describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { clampPopupSize, loadPopupSize, POPUP_DEFAULT, POPUP_MAX, POPUP_MIN, savePopupSize } from '../src/lib/popup-size';

describe('stored popup size', () => {
  it('loads the stored size within limits and falls back for missing values', async () => {
    expect(await loadPopupSize()).toEqual(POPUP_DEFAULT);
    await fakeBrowser.storage.local.set({ popupSize: { width: 9999, height: 400 } });
    expect(await loadPopupSize()).toEqual({ width: POPUP_MAX.width, height: 400 });
    await fakeBrowser.storage.local.set({ popupSize: { height: 500 } });
    expect(await loadPopupSize()).toEqual({ width: POPUP_DEFAULT.width, height: 500 });
  });

  it('saves a size within limits', async () => {
    await savePopupSize({ width: 100.4, height: 590.6 });
    expect((await fakeBrowser.storage.local.get('popupSize')).popupSize).toEqual({ width: POPUP_MIN.width, height: 591 });
  });

  it('accepts only finite numbers', () => {
    expect(clampPopupSize({ width: '700' as unknown as number, height: Number.POSITIVE_INFINITY })).toEqual(POPUP_DEFAULT);
  });
});

describe('clampPopupSize', () => {
  it('uses the default when nothing is stored', () => {
    expect(clampPopupSize(undefined)).toEqual(POPUP_DEFAULT);
    expect(clampPopupSize({ width: Number.NaN })).toEqual(POPUP_DEFAULT);
  });

  it('keeps the size within what the browser allows', () => {
    expect(clampPopupSize({ width: 2000, height: 2000 })).toEqual(POPUP_MAX);
    expect(clampPopupSize({ width: 10, height: 10 })).toEqual(POPUP_MIN);
  });

  it('rounds to whole pixels', () => {
    expect(clampPopupSize({ width: 500.6, height: 450.2 })).toEqual({ width: 501, height: 450 });
  });
});
