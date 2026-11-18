import { browser } from 'wxt/browser';
import type { Account, ActivationInput, ActivationResult, Snapshot } from './model';

/** Requests the popup and side panel send to the background service worker. */
export type Request =
  | { type: 'signIn' }
  | { type: 'signOut' }
  | { type: 'refresh'; force?: boolean }
  | { type: 'activate'; inputs: ActivationInput[]; label: string }
  | { type: 'quickActivate'; keys: string[]; label: string }
  | { type: 'deactivate'; key: string }
  | { type: 'cancel'; key: string }
  | { type: 'reactivate'; key: string }
  | { type: 'runPreset'; id: string }
  | { type: 'diagnose' }
  | { type: 'openWindow' }
  | { type: 'testNotification' };

export interface Responses {
  signIn: Account;
  signOut: void;
  refresh: Snapshot;
  activate: ActivationResult[];
  quickActivate: ActivationResult[];
  deactivate: void;
  cancel: void;
  reactivate: ActivationResult[];
  runPreset: ActivationResult[];
  diagnose: Diagnosis;
  openWindow: void;
  testNotification: void;
}

export interface Diagnosis {
  graph: string;
}

type Envelope<T> = { ok: true; value: T } | { ok: false; error: string };

export async function send<R extends Request>(request: R): Promise<Responses[R['type']]> {
  const res = (await browser.runtime.sendMessage(request)) as Envelope<Responses[R['type']]> | undefined;
  if (!res) throw new Error('The background service did not answer.');
  if (!res.ok) throw new Error(res.error);
  return res.value;
}

/** Wraps a handler result so errors survive the message boundary. */
export async function envelope<T>(work: () => Promise<T>): Promise<Envelope<T>> {
  try {
    return { ok: true, value: await work() };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
