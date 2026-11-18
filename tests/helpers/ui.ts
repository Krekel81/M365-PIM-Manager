/** Helpers for Svelte component tests in jsdom. */
import { flushSync, mount, tick, unmount, type Component } from 'svelte';
import { vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { Request, Responses } from '@/lib/messaging';
import { POPUP_DEFAULT } from '@/lib/popup-size';
import { DEFAULT_SETTINGS } from '@/lib/settings';
import { app } from '@/ui/state.svelte';

type Answer<K extends keyof Responses> =
  | Responses[K]
  | Error
  | ((request: Extract<Request, { type: K }>) => Responses[K] | Error | Promise<Responses[K]>);

/**
 * Stands in for the background service worker. Records every request the UI sends and answers
 * with the value given for its type, or with the message of an Error the way the real one does.
 * Restore it with vi.restoreAllMocks().
 */
export function fakeBackground(answers: { [K in keyof Responses]?: Answer<K> } = {}) {
  const requests: Request[] = [];
  vi.spyOn(fakeBrowser.runtime, 'sendMessage').mockImplementation((async (request: Request) => {
    requests.push(request);
    const answer = answers[request.type] as unknown;
    try {
      const value = typeof answer === 'function' ? await (answer as (r: Request) => unknown)(request) : answer;
      if (value instanceof Error) throw value;
      return { ok: true, value };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }) as never);
  return { requests, types: () => requests.map((r) => r.type) };
}

const mounted: (() => void)[] = [];

export function render<P extends Record<string, unknown>>(component: Component<P>, props: P = {} as P) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const instance = mount(component, { target, props });
  flushSync();
  const destroy = () => {
    unmount(instance);
    target.remove();
  };
  mounted.push(destroy);
  return { target, destroy };
}

/** Unmounts everything render() mounted. Call in afterEach. */
export function cleanup(): void {
  while (mounted.length) mounted.pop()?.();
  document.body.innerHTML = '';
}

/** Puts the shared app state back to a signed-out, empty state. */
export function resetApp(): void {
  app.snapshot = null;
  app.account = null;
  app.job = null;
  app.sync = { settings: { ...DEFAULT_SETTINGS }, favourites: [], order: [], presets: [], itemPrefs: {} };
  app.now = Date.now();
  app.pending = 0;
  app.requests = [];
  app.confirmation?.resolve(false);
  app.confirmation = null;
  app.toast = null;
  app.ready = true;
  app.popupSize = { ...POPUP_DEFAULT };
  flushSync();
}

/** Lets pending promises, storage writes and Svelte updates settle. Needs real timers. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await tick();
  }
  flushSync();
}

export function click(el: Element | null): void {
  if (!el) throw new Error('Element not found');
  (el as HTMLElement).click();
  flushSync();
}

/** Sets an input, select or textarea value and fires the events Svelte bindings listen to. */
export function setValue(el: Element | null, value: string): void {
  if (!el) throw new Error('Element not found');
  const field = el as HTMLInputElement;
  field.value = value;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  field.dispatchEvent(new Event('change', { bubbles: true }));
  flushSync();
}

export function setChecked(el: Element | null, checked: boolean): void {
  if (!el) throw new Error('Element not found');
  const box = el as HTMLInputElement;
  box.checked = checked;
  box.dispatchEvent(new Event('change', { bubbles: true }));
  box.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}

/** Finds a button by its visible text. */
export function button(root: ParentNode, text: string | RegExp): HTMLButtonElement | null {
  const all = [...root.querySelectorAll('button')];
  return (
    all.find((b) => (typeof text === 'string' ? b.textContent?.trim() === text : text.test(b.textContent ?? ''))) ?? null
  );
}

export function text(root: Element): string {
  return (root.textContent ?? '').replace(/\s+/g, ' ').trim();
}
