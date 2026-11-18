import { browser } from 'wxt/browser';
import { send, type Request, type Responses } from '@/lib/messaging';
import type { Account, ActiveEntry, EligibleItem, Job, Snapshot } from '@/lib/model';
import { DEFAULT_SETTINGS, loadSyncState, normalizeSyncValue, onSyncChanged, saveSync, type SyncState } from '@/lib/settings';
import { sortItems } from '@/lib/sorting';
import { clampPopupSize, loadPopupSize, POPUP_DEFAULT, savePopupSize, type PopupSize } from '@/lib/popup-size';

class AppState {
  snapshot = $state<Snapshot | null>(null);
  account = $state<Account | null>(null);
  job = $state<Job | null>(null);
  sync = $state<SyncState>({ settings: { ...DEFAULT_SETTINGS }, favourites: [], order: [], presets: [], itemPrefs: {} });
  now = $state(Date.now());
  /** Requests in flight. Several can overlap, for example a refresh while an activation runs. */
  pending = $state(0);
  busy = $derived(this.pending > 0);
  /** Question shown in the app's own dialog, see confirm(). */
  confirmation = $state<{ text: string; confirmLabel: string; resolve: (ok: boolean) => void } | null>(null);
  toast = $state<{ text: string; error: boolean } | null>(null);
  ready = $state(false);
  popupSize = $state<PopupSize>({ ...POPUP_DEFAULT });

  /** Items in the user's order: manual drag order first, otherwise by privilege. */
  items = $derived<EligibleItem[]>(sortItems(this.snapshot?.items ?? [], this.sync.order));

  activeByKey = $derived.by(() => {
    const map = new Map<string, ActiveEntry>();
    for (const a of this.snapshot?.active ?? []) {
      if (a.state === 'active' && a.endDateTime && new Date(a.endDateTime).getTime() < this.now) continue;
      const existing = map.get(a.key);
      if (!existing || (existing.state === 'pending' && a.state === 'active')) map.set(a.key, a);
    }
    return map;
  });

  async init(): Promise<void> {
    const local = await browser.storage.local.get(['snapshot', 'account', 'job']);
    this.snapshot = (local.snapshot as Snapshot | undefined) ?? null;
    this.account = (local.account as Account | undefined) ?? null;
    this.job = (local.job as Job | undefined) ?? null;
    this.sync = await loadSyncState();
    this.popupSize = await loadPopupSize();
    this.ready = true;

    browser.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes.snapshot) this.snapshot = (changes.snapshot.newValue as Snapshot | undefined) ?? null;
      if (changes.account) this.account = (changes.account.newValue as Account | undefined) ?? null;
      if (changes.job) this.job = (changes.job.newValue as Job | undefined) ?? null;
    });
    onSyncChanged((changed) => {
      this.sync = { ...this.sync, ...changed };
    });
    setInterval(() => (this.now = Date.now()), 15_000);

    if (this.account) {
      const stale = !this.snapshot || Date.now() - new Date(this.snapshot.loadedAt).getTime() > 60_000;
      if (stale) void this.call({ type: 'refresh' }, { quiet: true });
    }
  }

  async call<R extends Request>(request: R, opts: { quiet?: boolean; success?: string } = {}): Promise<Responses[R['type']] | undefined> {
    this.pending++;
    try {
      const value = await send(request);
      if (opts.success) this.flash(opts.success);
      return value;
    } catch (e) {
      if (!opts.quiet) this.flash(e instanceof Error ? e.message : String(e), true);
      return undefined;
    } finally {
      this.pending--;
    }
  }

  flash(text: string, error = false): void {
    this.toast = { text, error };
    const current = this.toast;
    setTimeout(() => {
      if (this.toast === current) this.toast = null;
    }, error ? 8000 : 3500);
  }

  async save<K extends keyof SyncState>(key: K, value: SyncState[K]): Promise<void> {
    const clean = normalizeSyncValue(key, $state.snapshot(value));
    this.sync = { ...this.sync, [key]: clean };
    await saveSync(key, clean);
  }

  /**
   * Asks a question in the app's own dialog. The browser's confirm() does not work reliably in
   * popups and side panels. Resolves to true when the user confirms.
   */
  confirm(text: string, confirmLabel = 'Continue'): Promise<boolean> {
    this.confirmation?.resolve(false);
    return new Promise((resolve) => {
      this.confirmation = { text, confirmLabel, resolve };
    });
  }

  answer(ok: boolean): void {
    const current = this.confirmation;
    this.confirmation = null;
    current?.resolve(ok);
  }

  /** Resizes the popup. Pass persist when the user is done (drag released, slider let go). */
  resizePopup(size: Partial<PopupSize>, persist = false): void {
    this.popupSize = clampPopupSize({ ...this.popupSize, ...size });
    if (persist) void savePopupSize($state.snapshot(this.popupSize));
  }

  /** PIM only allows deactivating, and so reactivating, 5 minutes after an activation started. */
  tooSoon(start: string | null): boolean {
    return !!start && this.now - new Date(start).getTime() < 5 * 60_000;
  }

  /** Deactivates and activates again for the item's default duration. Asks first when approval is needed. */
  async reactivate(item: EligibleItem): Promise<void> {
    if (
      item.requirements.approval &&
      !(await this.confirm(
        `${item.name} needs approval. Reactivating ends your current access until the new request is approved.`,
        'Reactivate',
      ))
    ) {
      return;
    }
    await this.call({ type: 'reactivate', key: item.key });
  }

  isFavourite(key: string): boolean {
    return this.sync.favourites.includes(key);
  }

  toggleFavourite(key: string): void {
    const favs = this.isFavourite(key) ? this.sync.favourites.filter((k) => k !== key) : [...this.sync.favourites, key];
    void this.save('favourites', favs);
  }
}

export const app = new AppState();
