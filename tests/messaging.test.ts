import { describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { envelope, send } from '@/lib/messaging';

/** Answers messages the way the background does: returns true and responds later. */
function answerWith(response: unknown) {
  const received: unknown[] = [];
  fakeBrowser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    received.push(message);
    setTimeout(() => sendResponse(response), 0);
    return true;
  });
  return received;
}

describe('envelope', () => {
  it('wraps a value', async () => {
    expect(await envelope(async () => 42)).toEqual({ ok: true, value: 42 });
    expect(await envelope(async () => undefined)).toEqual({ ok: true, value: undefined });
  });

  it('turns errors into a message that survives the message boundary', async () => {
    expect(await envelope(async () => Promise.reject(new Error('Boom')))).toEqual({ ok: false, error: 'Boom' });
    expect(await envelope(async () => Promise.reject('plain'))).toEqual({ ok: false, error: 'plain' });
    expect(
      await envelope(async () => {
        throw new TypeError('Bad type');
      }),
    ).toEqual({ ok: false, error: 'Bad type' });
  });
});

describe('send', () => {
  it('sends the request and returns the value', async () => {
    const received = answerWith({ ok: true, value: { graph: 'Token refresh works.' } });
    expect(await send({ type: 'diagnose' })).toEqual({ graph: 'Token refresh works.' });
    expect(received).toEqual([{ type: 'diagnose' }]);
  });

  it('throws the error the background reported', async () => {
    answerWith({ ok: false, error: 'Sign in first.' });
    await expect(send({ type: 'refresh' })).rejects.toThrow('Sign in first.');
  });

  it('throws when the background does not answer', async () => {
    fakeBrowser.runtime.onMessage.addListener(() => undefined);
    await expect(send({ type: 'refresh' })).rejects.toThrow('The background service did not answer.');
  });

  it('passes on a failure to reach the background', async () => {
    await expect(send({ type: 'refresh' })).rejects.toThrow('No listeners available');
  });
});
