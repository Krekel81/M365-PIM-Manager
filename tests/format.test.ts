import { describe, expect, it } from 'vitest';
import { formatClock, formatMinutes } from '@/lib/format';
import { durationOptions, notificationHint, shortcutsUrl, timeLeft } from '@/ui/format';

const time = (d: Date) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

describe('formatMinutes', () => {
  it('formats hours, minutes and both', () => {
    expect(formatMinutes(480)).toBe('8h');
    expect(formatMinutes(90)).toBe('1h 30m');
    expect(formatMinutes(45)).toBe('45m');
    expect(formatMinutes(1440)).toBe('24h');
    expect(formatMinutes(61)).toBe('1h 1m');
  });

  it('shows zero and negative values as 0m', () => {
    expect(formatMinutes(0)).toBe('0m');
    expect(formatMinutes(-15)).toBe('0m');
  });

  it('rounds before splitting so 59.6 minutes does not become 0h 60m', () => {
    expect(formatMinutes(59.6)).toBe('1h');
    expect(formatMinutes(119.5)).toBe('2h');
    expect(formatMinutes(30.4)).toBe('30m');
  });
});

describe('formatClock', () => {
  const now = new Date(2026, 10, 18, 9, 0).getTime();

  it('shows only the time for today', () => {
    const later = new Date(2026, 10, 18, 17, 32);
    expect(formatClock(later.toISOString(), now)).toBe(time(later));
  });

  it('adds the weekday for another day', () => {
    const tomorrow = new Date(2026, 10, 19, 1, 15);
    const weekday = tomorrow.toLocaleDateString([], { weekday: 'short' });
    expect(formatClock(tomorrow.toISOString(), now)).toBe(`${weekday} ${time(tomorrow)}`);
  });

  it('treats midnight as the next day', () => {
    const midnight = new Date(2026, 10, 19, 0, 0);
    expect(formatClock(midnight.toISOString(), now)).not.toBe(time(midnight));
  });
});

describe('timeLeft', () => {
  const now = Date.UTC(2026, 10, 18, 9, 0);
  const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();

  it('says Permanent without an end', () => {
    expect(timeLeft(null, now)).toBe('Permanent');
  });

  it('formats the time left', () => {
    expect(timeLeft(at(130), now)).toBe('2h 10m left');
    expect(timeLeft(at(45), now)).toBe('45m left');
  });

  it('says Ending when less than half a minute is left or the end passed', () => {
    expect(timeLeft(at(0.4), now)).toBe('Ending');
    expect(timeLeft(at(-5), now)).toBe('Ending');
  });
});

describe('durationOptions', () => {
  it('lists the steps below the maximum and the maximum itself', () => {
    expect(durationOptions(480)).toEqual([30, 60, 120, 180, 240, 360, 480]);
    expect(durationOptions(1440)).toEqual([30, 60, 120, 180, 240, 360, 480, 600, 720, 1440]);
  });

  it('keeps an odd maximum', () => {
    expect(durationOptions(90)).toEqual([30, 60, 90]);
    expect(durationOptions(20)).toEqual([20]);
  });

  it('adds a default that is not one of the steps', () => {
    expect(durationOptions(480, 90)).toEqual([30, 60, 90, 120, 180, 240, 360, 480]);
    expect(durationOptions(480, 45)).toEqual([30, 45, 60, 120, 180, 240, 360, 480]);
  });

  it('does not duplicate a default that is already listed or above the maximum', () => {
    expect(durationOptions(480, 120)).toEqual([30, 60, 120, 180, 240, 360, 480]);
    expect(durationOptions(480, 480)).toEqual([30, 60, 120, 180, 240, 360, 480]);
    expect(durationOptions(480, 600)).toEqual([30, 60, 120, 180, 240, 360, 480]);
    expect(durationOptions(480, 0)).toEqual([30, 60, 120, 180, 240, 360, 480]);
    expect(durationOptions(480, -30)).toEqual([30, 60, 120, 180, 240, 360, 480]);
  });
});

const EDGE_WIN =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0';
const CHROME_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const CHROME_LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const EDGE_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0';

describe('shortcutsUrl', () => {
  it('opens the shortcuts page of the running browser', () => {
    expect(shortcutsUrl(EDGE_WIN)).toBe('edge://extensions/shortcuts');
    expect(shortcutsUrl(CHROME_MAC)).toBe('chrome://extensions/shortcuts');
  });
});

describe('notificationHint', () => {
  it('points Windows users to the Windows notification settings', () => {
    const hint = notificationHint(EDGE_WIN);
    expect(hint).toContain('Windows Settings');
    expect(hint).toContain('Microsoft Edge');
    expect(hint).toContain('Do not disturb');
  });

  it('points Mac users to System Settings and Focus', () => {
    expect(notificationHint(CHROME_MAC)).toContain('select Google Chrome');
    expect(notificationHint(CHROME_MAC)).toContain('Focus');
    expect(notificationHint(EDGE_MAC)).toContain('select Microsoft Edge');
  });

  it('gives a general hint elsewhere', () => {
    expect(notificationHint(CHROME_LINUX)).toBe('Nothing showing up? Check that your system allows notifications from Google Chrome.');
  });
});
