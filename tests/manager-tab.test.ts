import { describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { MANAGER_PAGE, openManagerTab } from '@/lib/manager-tab';
import { fakes } from './helpers/fake-apis';

const PAGE = 'chrome-extension://test-extension-id/manager.html';

function context(overrides: { tabId?: number; windowId?: number; documentUrl?: string } = {}) {
  return { contextId: 'c', contextType: 'TAB', documentUrl: PAGE, frameId: 0, incognito: false, tabId: 5, windowId: 2, ...overrides };
}

function watch() {
  return {
    create: vi.spyOn(fakeBrowser.tabs, 'create'),
    activate: vi.spyOn(fakeBrowser.tabs, 'update').mockResolvedValue({} as never),
    focus: vi.spyOn(fakeBrowser.windows, 'update').mockResolvedValue({} as never),
  };
}

describe('openManagerTab', () => {
  it('serves the manager from its own page', () => {
    expect(fakeBrowser.runtime.getURL(MANAGER_PAGE)).toBe(PAGE);
  });

  it('opens the manager in a new tab', async () => {
    const tabs = watch();
    await openManagerTab();
    expect(fakes().getContexts).toHaveBeenCalledWith({ contextTypes: ['TAB'] });
    expect(tabs.create).toHaveBeenCalledWith({ url: PAGE });
    expect(tabs.activate).not.toHaveBeenCalled();
  });

  it('switches to the manager tab that is open and brings its window to the front', async () => {
    fakes().getContexts.mockResolvedValue([
      context({ documentUrl: 'chrome-extension://test-extension-id/popup.html', tabId: 3, windowId: 1 }),
      context({ documentUrl: `${PAGE}#favourites` }),
    ]);
    const tabs = watch();
    await openManagerTab();
    expect(tabs.activate).toHaveBeenCalledWith(5, { active: true });
    expect(tabs.focus).toHaveBeenCalledWith(2, { focused: true });
    expect(tabs.create).not.toHaveBeenCalled();
  });

  it('does not mistake another page or one without a URL for the manager', async () => {
    fakes().getContexts.mockResolvedValue([
      context({ documentUrl: 'chrome-extension://test-extension-id/manager.html.bak' }),
      context({ documentUrl: undefined }),
    ]);
    const tabs = watch();
    await openManagerTab();
    expect(tabs.activate).not.toHaveBeenCalled();
    expect(tabs.create).toHaveBeenCalledWith({ url: PAGE });
  });

  it('opens a new tab when the open one closed in the meantime', async () => {
    fakes().getContexts.mockResolvedValue([context()]);
    const tabs = watch();
    tabs.activate.mockRejectedValue(new Error('No tab with id: 5.'));
    await openManagerTab();
    expect(tabs.focus).not.toHaveBeenCalled();
    expect(tabs.create).toHaveBeenCalledWith({ url: PAGE });
  });

  it('passes on a failure to open the tab', async () => {
    vi.spyOn(fakeBrowser.tabs, 'create').mockRejectedValue(new Error('Tabs cannot be edited right now.'));
    await expect(openManagerTab()).rejects.toThrow('Tabs cannot be edited right now.');
  });
});
