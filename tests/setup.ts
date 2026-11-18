import { afterEach, beforeEach, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { installFakeApis } from './helpers/fake-apis';

beforeEach(() => {
  fakeBrowser.reset();
  installFakeApis();
});

afterEach(() => {
  vi.useRealTimers();
});
