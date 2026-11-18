import { browser } from 'wxt/browser';

/**
 * Microsoft's token endpoint refuses token requests that carry an Origin header unless the client
 * is registered as a single-page app (AADSTS9002326 / AADSTS9002327). The first-party clients this
 * extension uses are native clients, so the Origin header that Chrome adds to the service worker's
 * fetch has to be removed. Origin is a forbidden fetch header, so a declarativeNetRequest session
 * rule does it instead. The rule only matches POSTs to the Microsoft login host that come from
 * outside any tab.
 */
const RULE_ID = 9001;

export type OriginRuleMode = 'extension-only' | 'no-tab';

export async function installOriginRule(mode: OriginRuleMode = 'extension-only'): Promise<void> {
  const condition: Record<string, unknown> = {
    urlFilter: '|https://login.microsoftonline.com/',
    resourceTypes: ['xmlhttprequest'],
    requestMethods: ['post'],
    tabIds: [-1],
  };
  if (mode === 'extension-only') condition.initiatorDomains = [browser.runtime.id];
  await browser.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [RULE_ID],
    addRules: [
      {
        id: RULE_ID,
        priority: 1,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [{ header: 'origin', operation: 'remove' }],
        },
        condition,
      } as never,
    ],
  });
}

/** Error codes Entra returns when an Origin header reached the token endpoint. */
export function isOriginError(description: string | undefined): boolean {
  return !!description && /AADSTS900232[67]/.test(description);
}
