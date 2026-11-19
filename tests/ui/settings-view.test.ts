import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import SettingsView from '@/ui/components/SettingsView.svelte';
import type { Account } from '@/lib/model';
import { DEFAULT_SETTINGS, GRAPH_POWERSHELL_CLIENT_ID, NATIVE_CLIENT_REDIRECT, type Settings } from '@/lib/settings';
import { app } from '@/ui/state.svelte';
import { ACCOUNT } from '../helpers/items';
import { button, cleanup, click, fakeBackground, render, resetApp, setChecked, setValue, settle, text } from '../helpers/ui';

/** The application (client) ID of an app registration of your own. */
const OWN_CLIENT = '6f1b8a52-93d4-4c7e-b0a1-5d2e9c3f7a48';
const OWN_REDIRECT = 'https://login.microsoftonline.com/organizations/oauth2/nativeclient';

const EDGE_ON_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 Edg/130.0';

function view(options: { account?: Account | null; settings?: Partial<Settings> } = {}) {
  app.account = options.account === undefined ? ACCOUNT : options.account;
  app.sync = { ...app.sync, settings: { ...DEFAULT_SETTINGS, template: 'Fix {role}', ...options.settings } };
  flushSync();
  const { target } = render(SettingsView);
  const field = <T extends Element = HTMLInputElement>(label: string): T => {
    const found = [...target.querySelectorAll('label')].find((l) => text(l).startsWith(label));
    if (!found) throw new Error(`No field ${label}`);
    return found.querySelector('input, textarea, select') as unknown as T;
  };
  const save = async () => {
    click(button(target, 'Save settings'));
    await settle();
  };
  const preview = () => text(target.querySelector('.preview')!).replace(/^Preview: /, '');
  return { target, field, save, preview };
}

async function storedSettings(): Promise<Settings | undefined> {
  return (await fakeBrowser.storage.sync.get('settings')).settings as Settings | undefined;
}

function slide(input: HTMLInputElement, value: number, release = false): void {
  input.value = String(value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  if (release) input.dispatchEvent(new Event('change', { bubbles: true }));
  flushSync();
}

beforeEach(resetApp);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('SettingsView', () => {
  describe('account', () => {
    it('offers sign-in when signed out', async () => {
      const bg = fakeBackground({ signIn: ACCOUNT });
      const v = view({ account: null });
      expect(button(v.target, 'Sign out')).toBeNull();
      click(button(v.target, 'Sign in with Microsoft'));
      await settle();
      expect(bg.requests).toEqual([{ type: 'signIn' }]);
      expect(app.toast).toEqual({ text: 'Signed in.', error: false });
    });

    it('shows who is signed in', () => {
      const v = view();
      expect(text(v.target)).toContain('Signed in as Admin');
      expect(text(v.target)).toContain('admin@contoso.com · tenant tenant-1');
      cleanup();
      const unnamed = view({ account: { ...ACCOUNT, name: '' } });
      expect(text(unnamed.target)).toContain('Signed in as admin@contoso.com');
    });

    it('switches account and signs out', async () => {
      const bg = fakeBackground({ signIn: ACCOUNT, signOut: undefined });
      const v = view();
      click(button(v.target, 'Switch account'));
      await settle();
      click(button(v.target, 'Sign out'));
      await settle();
      expect(bg.types()).toEqual(['signIn', 'signOut']);
      expect(app.toast).toEqual({ text: 'Signed out.', error: false });
    });

    it('shows the result of the token refresh test', async () => {
      const bg = fakeBackground({ diagnose: { graph: 'Graph token refreshed, valid until 17:00.' } });
      const v = view();
      click(button(v.target, 'Test token refresh'));
      await settle();
      expect(bg.types()).toEqual(['diagnose']);
      expect(text(v.target)).toContain('Graph token refreshed, valid until 17:00.');
    });

    it('shows a failed token refresh test as an error', async () => {
      fakeBackground({ diagnose: new Error('Not signed in.') });
      const v = view();
      click(button(v.target, 'Test token refresh'));
      await settle();
      expect(app.toast).toEqual({ text: 'Not signed in.', error: true });
      expect(v.target.querySelector('p.small')).toBeNull();
    });
  });

  describe('form', () => {
    it('starts with the saved settings', () => {
      const v = view({
        settings: {
          tenant: 'contoso.com',
          marker: '[M]',
          markerPosition: 'prefix',
          ticketSystem: 'ServiceNow',
          defaultDurationMinutes: 120,
          notifyBeforeMinutes: 15,
          notifyOnActivation: false,
        },
      });
      expect(v.field('Tenant').value).toBe('contoso.com');
      expect(v.field<HTMLTextAreaElement>('Template').value).toBe('Fix {role}');
      expect(v.field('Marker').value).toBe('[M]');
      expect(v.field<HTMLSelectElement>('Marker position').value).toBe('prefix');
      expect(v.field('Ticket system name').value).toBe('ServiceNow');
      expect(v.field('Default duration').value).toBe('120');
      expect(v.field('Remind before expiry').value).toBe('15');
      expect(v.field('Notify when an activation').checked).toBe(false);
    });

    it('previews the justification as it is typed', () => {
      const v = view({ settings: { template: 'Fix {role} by {upn}' } });
      expect(v.preview()).toBe('Fix Global Administrator by admin@contoso.com');
      setValue(v.field('Marker'), '[M]');
      expect(v.preview()).toBe('Fix Global Administrator by admin@contoso.com [M]');
      setValue(v.field('Marker position'), 'prefix');
      expect(v.preview()).toBe('[M] Fix Global Administrator by admin@contoso.com');
      setValue(v.field('Template'), '{type} {scope}');
      expect(v.preview()).toBe('[M] Entra role Directory');
    });

    it('generates a random marker', () => {
      const v = view();
      click(button(v.target, 'Generate'));
      const first = v.field('Marker').value;
      expect(first).toMatch(/^\[PIMX-[0-9A-F]{10}\]$/);
      expect(v.preview()).toBe(`Fix Global Administrator ${first}`);
      click(button(v.target, 'Generate'));
      expect(v.field('Marker').value).not.toBe(first);
      expect(app.sync.settings.marker).toBe('');
    });

    it('saves every field', async () => {
      const v = view({ account: null });
      setValue(v.field('Tenant'), 'fabrikam.com');
      setValue(v.field('Template'), 'Work on {role}');
      setValue(v.field('Marker'), '[X]');
      setValue(v.field('Marker position'), 'prefix');
      setValue(v.field('Ticket system name'), 'Jira');
      setValue(v.field('Default duration'), '90');
      setValue(v.field('Remind before expiry'), '5');
      setChecked(v.field('Notify when an activation'), false);
      await v.save();
      const expected: Settings = {
        ...DEFAULT_SETTINGS,
        tenant: 'fabrikam.com',
        template: 'Work on {role}',
        marker: '[X]',
        markerPosition: 'prefix',
        ticketSystem: 'Jira',
        defaultDurationMinutes: 90,
        notifyBeforeMinutes: 5,
        notifyOnActivation: false,
      };
      expect(app.sync.settings).toEqual(expected);
      expect(await storedSettings()).toEqual(expected);
      expect(app.toast).toEqual({ text: 'Settings saved.', error: false });
    });

    it('keeps changes to itself until saved', () => {
      const v = view();
      setValue(v.field('Template'), 'Unsaved');
      expect(app.sync.settings.template).toBe('Fix {role}');
    });

    it('follows changes made elsewhere in the fields not edited here', () => {
      const v = view({ settings: { tenant: 'contoso.com' } });
      setValue(v.field('Template'), 'Mine');
      setValue(v.field('Default duration'), '');
      app.sync = {
        ...app.sync,
        settings: { ...app.sync.settings, template: 'Theirs', marker: '[B]', defaultDurationMinutes: 120, notifyOnActivation: false },
      };
      flushSync();
      expect(v.field<HTMLTextAreaElement>('Template').value).toBe('Mine');
      expect(v.field('Default duration').value).toBe('');
      expect(v.field('Marker').value).toBe('[B]');
      expect(v.field('Notify when an activation').checked).toBe(false);
      expect(v.field('Tenant').value).toBe('contoso.com');
      expect(v.preview()).toBe('Mine [B]');
    });

    it('saves the edits made here together with the changes made elsewhere', async () => {
      const v = view({ account: null });
      setValue(v.field('Template'), 'Mine');
      app.sync = { ...app.sync, settings: { ...app.sync.settings, marker: '[B]', notifyOnActivation: false } };
      flushSync();
      await v.save();
      expect(await storedSettings()).toEqual({ ...DEFAULT_SETTINGS, template: 'Mine', marker: '[B]', notifyOnActivation: false });
      // Once saved, the field follows changes made elsewhere again.
      app.sync = { ...app.sync, settings: { ...app.sync.settings, template: 'Later' } };
      flushSync();
      expect(v.field<HTMLTextAreaElement>('Template').value).toBe('Later');
    });

    it('shows the stored value again for emptied fields', async () => {
      const v = view({ settings: { tenant: 'contoso.com', defaultDurationMinutes: 60, notifyBeforeMinutes: 30 } });
      setValue(v.field('Tenant'), '   ');
      setValue(v.field('Default duration'), '');
      setValue(v.field('Remind before expiry'), '');
      await v.save();
      expect(v.field('Tenant').value).toBe('organizations');
      expect(v.field('Default duration').value).toBe('0');
      expect(v.field('Remind before expiry').value).toBe('10');
      expect(await storedSettings()).toMatchObject({ tenant: 'organizations', defaultDurationMinutes: 0, notifyBeforeMinutes: 10 });
    });

    const SIGN_IN_AGAIN = { text: 'Sign-in settings changed. Sign out and sign in again to use them.', error: false };

    it('asks to sign in again after a tenant change', async () => {
      const v = view({ settings: { tenant: 'contoso.com' } });
      setValue(v.field('Tenant'), 'fabrikam.com');
      await v.save();
      expect(app.toast).toEqual(SIGN_IN_AGAIN);
    });

    it('asks to sign in again after switching to another app registration', async () => {
      const v = view({ settings: { tenant: 'contoso.com' } });
      click(button(v.target, 'Show advanced'));
      setValue(v.field('Client id'), OWN_CLIENT);
      await v.save();
      expect(app.toast).toEqual(SIGN_IN_AGAIN);
      setValue(v.field('Redirect URI'), OWN_REDIRECT);
      await v.save();
      expect(app.toast).toEqual(SIGN_IN_AGAIN);
      expect(await storedSettings()).toMatchObject({ tenant: 'contoso.com', graphClientId: OWN_CLIENT, graphRedirectUri: OWN_REDIRECT });
    });

    it('does not ask to sign in again for settings that leave sign-in as it is', async () => {
      const v = view({ settings: { tenant: 'contoso.com' } });
      setValue(v.field('Template'), 'Other {role}');
      click(button(v.target, 'Show advanced'));
      setValue(v.field('Client id'), ` ${GRAPH_POWERSHELL_CLIENT_ID} `);
      setValue(v.field('Redirect URI'), `${NATIVE_CLIENT_REDIRECT} `);
      await v.save();
      expect(app.toast).toEqual({ text: 'Settings saved.', error: false });
      expect((await storedSettings())?.template).toBe('Other {role}');
    });

    it('does not count spaces around the same tenant as a change', async () => {
      const v = view({ settings: { tenant: 'contoso.com' } });
      setValue(v.field('Tenant'), ' contoso.com ');
      await v.save();
      expect(app.toast).toEqual({ text: 'Settings saved.', error: false });
      expect(v.field('Tenant').value).toBe('contoso.com');
    });

    it('does not ask to sign in again when signed out', async () => {
      const v = view({ account: null, settings: { tenant: 'contoso.com' } });
      setValue(v.field('Tenant'), 'fabrikam.com');
      await v.save();
      expect(app.toast).toEqual({ text: 'Settings saved.', error: false });
    });
  });

  describe('activation', () => {
    it('opens the shortcut settings', () => {
      const create = vi.spyOn(fakeBrowser.tabs, 'create');
      const v = view();
      click(button(v.target, 'Keyboard shortcuts'));
      expect(create).toHaveBeenCalledWith({ url: 'chrome://extensions/shortcuts' });
    });

    it('resets the custom order', async () => {
      app.sync = { ...app.sync, order: ['entra:a:/'] };
      const v = view();
      click(button(v.target, 'Reset custom order'));
      await settle();
      expect(app.sync.order).toEqual([]);
      expect((await fakeBrowser.storage.sync.get('order')).order).toEqual([]);
      expect(app.toast).toEqual({ text: 'Order reset to privilege ranking.', error: false });
    });
  });

  describe('notifications', () => {
    it('sends a test notification', async () => {
      const bg = fakeBackground({ testNotification: undefined });
      const v = view();
      click(button(v.target, 'Send test notification'));
      await settle();
      expect(bg.types()).toEqual(['testNotification']);
      expect(app.toast).toEqual({ text: 'Test notification sent.', error: false });
    });

    it('says why the test notification could not be sent', async () => {
      fakeBackground({ testNotification: new Error('Notifications are blocked for this extension.') });
      const v = view();
      click(button(v.target, 'Send test notification'));
      await settle();
      expect(app.toast).toEqual({ text: 'Notifications are blocked for this extension.', error: true });
    });

    it('explains where to allow notifications on this system', () => {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(EDGE_ON_WINDOWS);
      const v = view();
      expect(text(v.target)).toContain(
        'Nothing showing up? In Windows Settings, open System > Notifications, make sure Microsoft Edge is allowed and turn off Do not disturb.',
      );
    });
  });

  describe('popup size', () => {
    it('resizes while sliding and stores the size when let go', async () => {
      const v = view();
      expect(text(v.target)).toContain('Width: 560 px');
      expect(text(v.target)).toContain('Height: 600 px');
      slide(v.field('Width'), 700);
      expect(app.popupSize).toEqual({ width: 700, height: 600 });
      expect(text(v.target)).toContain('Width: 700 px');
      await settle();
      expect(await fakeBrowser.storage.local.get('popupSize')).toEqual({});
      slide(v.field('Height'), 450, true);
      await settle();
      expect((await fakeBrowser.storage.local.get('popupSize')).popupSize).toEqual({ width: 700, height: 450 });
    });

    it('limits the sliders to what the browser allows', () => {
      const v = view();
      const width = v.field('Width');
      const height = v.field('Height');
      expect([width.min, width.max, height.min, height.max]).toEqual(['380', '800', '360', '600']);
    });

    it('resets the size', async () => {
      app.popupSize = { width: 400, height: 400 };
      const v = view();
      click(button(v.target, 'Reset size'));
      await settle();
      expect(app.popupSize).toEqual({ width: 560, height: 600 });
      expect((await fakeBrowser.storage.local.get('popupSize')).popupSize).toEqual({ width: 560, height: 600 });
    });
  });

  describe('advanced', () => {
    it('shows the client settings on request and restores the Microsoft client', async () => {
      const v = view();
      expect(() => v.field('Client id')).toThrow();
      click(button(v.target, 'Show advanced'));
      expect(v.field('Client id').value).toBe(GRAPH_POWERSHELL_CLIENT_ID);
      expect(v.field('Redirect URI').value).toBe(NATIVE_CLIENT_REDIRECT);
      setValue(v.field('Client id'), ` ${OWN_CLIENT} `);
      setValue(v.field('Redirect URI'), OWN_REDIRECT);
      await v.save();
      expect(await storedSettings()).toMatchObject({ graphClientId: OWN_CLIENT, graphRedirectUri: OWN_REDIRECT });
      expect(v.field('Client id').value).toBe(OWN_CLIENT);
      click(button(v.target, 'Restore Microsoft client'));
      expect(v.field('Client id').value).toBe(GRAPH_POWERSHELL_CLIENT_ID);
      expect(v.field('Redirect URI').value).toBe(NATIVE_CLIENT_REDIRECT);
      await v.save();
      expect(await storedSettings()).toMatchObject({ graphClientId: GRAPH_POWERSHELL_CLIENT_ID, graphRedirectUri: NATIVE_CLIENT_REDIRECT });
      click(button(v.target, 'Hide advanced'));
      expect(() => v.field('Client id')).toThrow();
    });

    it('keeps the other unsaved fields when restoring the client', () => {
      const v = view();
      setValue(v.field('Template'), 'Draft');
      click(button(v.target, 'Show advanced'));
      click(button(v.target, 'Restore Microsoft client'));
      expect(v.field('Template').value).toBe('Draft');
    });

    it('refuses a client id that is not a GUID and shows where it is', async () => {
      const v = view({ account: null });
      click(button(v.target, 'Show advanced'));
      setValue(v.field('Client id'), 'my-client');
      setValue(v.field('Template'), 'Draft');
      click(button(v.target, 'Hide advanced'));
      await v.save();
      expect(app.toast).toEqual({ text: 'Client id must be the application (client) ID of the app registration, a GUID.', error: true });
      expect(v.field('Client id').value).toBe('my-client');
      expect(await storedSettings()).toBeUndefined();
      expect(app.sync.settings.template).toBe('Fix {role}');
    });

    it('refuses a redirect URI off the Microsoft sign-in host', async () => {
      const v = view({ account: null });
      click(button(v.target, 'Show advanced'));
      for (const uri of [
        'https://example.test/callback',
        'http://login.microsoftonline.com/common/oauth2/nativeclient',
        'https://login.microsoftonline.com.evil.example/common/oauth2/nativeclient',
        'https://user:pass@login.microsoftonline.com/common/oauth2/nativeclient',
        'urn:ietf:wg:oauth:2.0:oob',
      ]) {
        setValue(v.field('Redirect URI'), uri);
        await v.save();
        expect(app.toast).toEqual({
          text: `Redirect URI must be on https://login.microsoftonline.com, such as ${NATIVE_CLIENT_REDIRECT}.`,
          error: true,
        });
      }
      expect(await storedSettings()).toBeUndefined();
    });

    it('warns that an own app registration needs the tenant', () => {
      const v = view({ account: null });
      const hint = () => v.field('Tenant').parentElement!.querySelector('small')!;
      expect(text(hint())).toBe('Use "organizations" to choose at sign-in.');
      expect(hint().classList.contains('warn-text')).toBe(false);
      click(button(v.target, 'Show advanced'));
      setValue(v.field('Client id'), OWN_CLIENT);
      expect(text(hint())).toBe('Your own app registration needs your tenant ID or domain here, unless it is multi tenant.');
      expect(hint().classList.contains('warn-text')).toBe(true);
      for (const alias of ['common', ' Organizations ', '']) {
        setValue(v.field('Tenant'), alias);
        expect(hint().classList.contains('warn-text')).toBe(true);
      }
      setValue(v.field('Tenant'), 'contoso.onmicrosoft.com');
      expect(hint().classList.contains('warn-text')).toBe(false);
      setValue(v.field('Tenant'), 'organizations');
      click(button(v.target, 'Restore Microsoft client'));
      expect(hint().classList.contains('warn-text')).toBe(false);
    });

    it('saves an own app registration with its tenant', async () => {
      const v = view({ account: null });
      setValue(v.field('Tenant'), 'contoso.onmicrosoft.com');
      click(button(v.target, 'Show advanced'));
      setValue(v.field('Client id'), OWN_CLIENT);
      await v.save();
      expect(app.toast).toEqual({ text: 'Settings saved.', error: false });
      expect(await storedSettings()).toMatchObject({
        tenant: 'contoso.onmicrosoft.com',
        graphClientId: OWN_CLIENT,
        graphRedirectUri: NATIVE_CLIENT_REDIRECT,
      });
    });
  });

  describe('tenant', () => {
    it('refuses a value that is not a tenant ID or domain', async () => {
      const v = view({ settings: { tenant: 'contoso.com' } });
      for (const tenant of ['contoso.com/../evil', 'https://contoso.com', 'contoso com', '-contoso.com', 'contoso.com?x=1']) {
        setValue(v.field('Tenant'), tenant);
        await v.save();
        expect(app.toast).toEqual({
          text: 'Tenant must be a tenant ID, a domain such as contoso.onmicrosoft.com, or "organizations".',
          error: true,
        });
      }
      expect(await storedSettings()).toBeUndefined();
      expect(app.sync.settings.tenant).toBe('contoso.com');
      expect(button(v.target, 'Hide advanced')).toBeNull();
    });

    it('accepts a tenant ID, a domain and the aliases', async () => {
      const v = view({ account: null });
      for (const tenant of ['72f988bf-86f1-41af-91ab-2d7cd011db47', 'contoso.onmicrosoft.com', 'common', 'organizations']) {
        setValue(v.field('Tenant'), tenant);
        await v.save();
        expect(app.toast).toEqual({ text: 'Settings saved.', error: false });
        expect((await storedSettings())?.tenant).toBe(tenant);
      }
    });
  });
});
