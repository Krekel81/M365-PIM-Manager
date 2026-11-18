/** Kind of PIM assignment the extension can activate. */
export type ItemKind = 'entra' | 'group';

/** Requirements read from (or learned about) the PIM policy of one eligible item. */
export interface Requirements {
  justification: boolean;
  ticket: boolean;
  mfa: boolean;
  /** Conditional Access authentication context claim value, for example "c1". */
  authContext: string | null;
  approval: boolean;
  /** Maximum activation duration in minutes. */
  maxDurationMinutes: number;
  /** Where the values came from: the policy API, or learned from a failed activation. */
  source: 'policy' | 'learned' | 'default';
}

export const DEFAULT_REQUIREMENTS: Requirements = {
  justification: true,
  ticket: false,
  mfa: false,
  authContext: null,
  approval: false,
  maxDurationMinutes: 480,
  source: 'default',
};

/** One thing the user is eligible to activate. */
export interface EligibleItem {
  /** Stable key used for favourites, ordering and presets. */
  key: string;
  kind: ItemKind;
  /** Display name: role name or group name. */
  name: string;
  /** Extra line: scope for roles, "Member"/"Owner" for groups. */
  detail: string;
  roleDefinitionId: string;
  /** Entra: directoryScopeId. Group: group id. */
  scope: string;
  /** Groups only. */
  accessId?: 'member' | 'owner';
  /** Eligibility end, null when permanent. */
  eligibleUntil: string | null;
  /** Higher means more privileged. */
  rank: number;
  isPrivileged: boolean;
  requirements: Requirements;
}

export type ActiveState = 'active' | 'pending';

/** An active activation or a pending request for an item. */
export interface ActiveEntry {
  key: string;
  state: ActiveState;
  /** Start of the activation, ISO string. */
  startDateTime: string | null;
  /** End of the activation, ISO string, null when permanent. */
  endDateTime: string | null;
  /** True when the user holds the access through a permanent or admin assignment, not a PIM activation. */
  permanent: boolean;
  /** Request id, used to cancel pending requests. */
  requestId?: string;
}

export interface Snapshot {
  items: EligibleItem[];
  active: ActiveEntry[];
  /** Errors per source so the UI can say what failed to load. */
  errors: Partial<Record<ItemKind, string>>;
  /** True when a refresh failed because the user has to sign in again. */
  needsSignIn: boolean;
  loadedAt: string;
}

/** Progress of the latest activation run, shown by the popup and side panel. */
export interface Job {
  id: string;
  label: string;
  running: boolean;
  startedAt: string;
  total: number;
  /** Items in the run, so the list can show which ones are still being worked on. Missing in jobs saved by older versions. */
  keys?: string[];
  /** A reactivation ends the running activation first. */
  kind?: 'activate' | 'reactivate';
  results: ActivationResult[];
}

export interface Preset {
  id: string;
  name: string;
  itemKeys: string[];
  /** Keyboard shortcut slot 1 to 10, or null. */
  slot: number | null;
  /** Optional preset-specific template; falls back to the global template. */
  template?: string;
}

export interface ItemPref {
  /** Default activation duration in minutes; capped at the policy maximum. */
  durationMinutes?: number;
}

export interface ActivationInput {
  key: string;
  /** The text PIM receives: variables filled in and the marker added. */
  justification: string;
  /** The justification as written, before its variables were filled in. A reactivation renders it again. */
  template?: string;
  /** Name of the preset the activation came from, for the {preset} variable. */
  presetName?: string;
  ticketNumber?: string;
  ticketSystem?: string;
  durationMinutes: number;
}

export type ActivationStatus = 'activated' | 'pending' | 'failed' | 'skipped';

export interface ActivationResult {
  key: string;
  name: string;
  status: ActivationStatus;
  message?: string;
  /** Activated only: the duration PIM accepted, which can be shorter than asked for. */
  durationMinutes?: number;
  /** Activated only: when the activation ends, ISO string. */
  endDateTime?: string;
}

export interface Account {
  oid: string;
  upn: string;
  name: string;
  tenantId: string;
}
