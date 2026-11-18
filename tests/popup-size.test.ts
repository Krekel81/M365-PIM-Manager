import { describe, expect, it } from 'vitest';
import { clampPopupSize, POPUP_DEFAULT, POPUP_MAX, POPUP_MIN } from '../src/lib/popup-size';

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
