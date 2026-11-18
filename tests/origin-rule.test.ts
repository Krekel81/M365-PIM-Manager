import { describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { installOriginRule, TOKEN_URL_FILTER } from '@/lib/auth/origin-rule';
import { fakes } from './helpers/fake-apis';

type Update = { removeRuleIds: number[]; addRules: Record<string, unknown>[] };
const updates = () => fakes().updateSessionRules.mock.calls.map((c) => c[0] as Update);

describe('installOriginRule', () => {
  it('removes only the Origin header, only on token POSTs the extension sends outside any tab', async () => {
    await installOriginRule();
    expect(updates()).toEqual([
      {
        removeRuleIds: [9001],
        addRules: [
          {
            id: 9001,
            priority: 1,
            action: { type: 'modifyHeaders', requestHeaders: [{ header: 'origin', operation: 'remove' }] },
            condition: {
              urlFilter: TOKEN_URL_FILTER,
              resourceTypes: ['xmlhttprequest'],
              requestMethods: ['post'],
              tabIds: [-1],
              initiatorDomains: [fakeBrowser.runtime.id],
            },
          },
        ],
      },
    ]);
  });

  it('drops the initiator in the broader mode and keeps every other limit', async () => {
    await installOriginRule('no-tab');
    const rule = updates()[0].addRules[0] as { condition: Record<string, unknown>; action: unknown };
    expect(rule.condition).toEqual({ urlFilter: TOKEN_URL_FILTER, resourceTypes: ['xmlhttprequest'], requestMethods: ['post'], tabIds: [-1] });
    expect(rule.action).toEqual({ type: 'modifyHeaders', requestHeaders: [{ header: 'origin', operation: 'remove' }] });
  });

  it('replaces its own rule instead of adding a second one', async () => {
    await installOriginRule();
    await installOriginRule('no-tab');
    expect(updates().map((u) => u.removeRuleIds)).toEqual([[9001], [9001]]);
    expect(updates().every((u) => u.addRules.length === 1 && u.addRules[0].id === 9001)).toBe(true);
  });

  it('passes a failed install on', async () => {
    fakes().updateSessionRules.mockRejectedValueOnce(new Error('Rules API unavailable'));
    await expect(installOriginRule()).rejects.toThrow('Rules API unavailable');
  });
});
