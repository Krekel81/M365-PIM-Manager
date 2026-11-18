import { browser } from 'wxt/browser';

/** The extension UI in a normal browser tab, with all the room the window has. */
export const MANAGER_PAGE = '/manager.html';

/**
 * The manager tab, when one is open. Found among the extension's own pages, which needs no
 * permission to read the URLs of other tabs.
 */
async function findManagerTab(page: string): Promise<{ tabId: number; windowId: number } | undefined> {
  const contexts = await browser.runtime.getContexts({ contextTypes: ['TAB'] });
  // Compared without a query or hash, which the page may have picked up.
  return contexts.find((c) => c.documentUrl?.split(/[?#]/)[0] === page);
}

/** Switches to the manager tab when one is open, otherwise opens it in a new tab. */
export async function openManagerTab(): Promise<void> {
  const page = browser.runtime.getURL(MANAGER_PAGE);
  const open = await findManagerTab(page);
  if (open) {
    try {
      await browser.tabs.update(open.tabId, { active: true });
      await browser.windows.update(open.windowId, { focused: true });
      return;
    } catch {
      // Closed in the meantime, so open a new one.
    }
  }
  await browser.tabs.create({ url: page });
}
