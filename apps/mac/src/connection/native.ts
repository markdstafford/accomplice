import type { AppearanceValues, HealthResponse } from '@accomplice/contract';

type Note = { version: string; date: string; bullets: string[] };
type Reason =
  | 'download'
  | 'verification'
  | 'space'
  | 'refused'
  | 'backup'
  | 'stop'
  | 'window'
  | 'exchange';
export type UpdateFailure = {
  state: 'failed';
  id: string;
  attemptId: string;
  installedVersion: string;
  reason: Reason;
  requiredFreeBytes?: number | null;
};

export type UpdateProgress = {
  state: 'preparing';
  step: 'downloading' | 'checking' | 'canceling' | 'installing';
  version: string | null;
  received: number;
  total: number | null;
  notes: Note[];
  missingHistory: boolean;
};

export type ReleaseState =
  | { state: 'none' | 'busy' | 'handedOff' }
  | UpdateProgress
  | {
      state: 'available';
      id: string;
      version: string;
      installedVersion: string;
      notes: Note[];
      missingHistory: boolean;
    }
  | UpdateFailure;

export interface ConnectionInfo {
  baseUrl: string;
  secret: string | null;
  installedRelease?: string;
  replacementPending?: boolean;
  recoveredUpdate?: boolean;
}

export type PowerEvent = 'will-sleep' | 'did-wake';
type Stop = () => void;
type Events = {
  'service-power': PowerEvent;
  'open-settings': null;
  'open-shortcuts': null;
  'undo-choice': null;
};

export const registrationFailureMessage =
  'Could not register the background service. Check Login Items, then retry.';

export type BackgroundStatus =
  | 'development'
  | 'needs-registration'
  | 'enabled'
  | 'approval-required'
  | 'maintenance-hold'
  | 'preparation-required'
  | 'removal-pending'
  | 'removed'
  | 'setup-pending';

export type ReplacementStart =
  | { state: 'active'; version: string }
  | { state: 'pending'; approval: boolean; resume: boolean; command: string }
  | { state: 'retired'; restart: boolean; restored: boolean; command: string };

export interface NativeClient {
  backgroundStatus?(): Promise<BackgroundStatus>;
  removeBackgroundService?(): Promise<void>;
  setupBackgroundService?(): Promise<void>;
  openLoginItems?(): Promise<void>;
  connectionInfo(): Promise<ConnectionInfo>;
  startService(): Promise<void>;
  releaseUpdate?(offerId?: string): Promise<ReleaseState>;
  /** False once the installer has the update, or if none is running. */
  cancelUpdate?(): Promise<boolean>;
  resumeUpdate?(): Promise<void>;
  openReleaseChangelog?(): Promise<void>;
  replacementDisplay?(): Promise<{
    savingVersion?: string | null;
    backupVerified: boolean;
    start?: ReplacementStart | null;
  }>;
  installedHealth?(): Promise<HealthResponse | null>;
  showInApplications?(): Promise<void>;
  openSource?(url: string): Promise<void>;
  openSourcePlace?(url: string): Promise<void>;
  openMarkdownLink?(url: string): Promise<void>;
  openSlackSetup?(): Promise<void>;
  updateShortcutHints?(hints: {
    settings: string;
    shortcuts: string;
  }): Promise<void>;
  setAppIcon?(
    icon: AppearanceValues['appIcon'],
    accent: AppearanceValues['accent'],
  ): Promise<void>;
  listen<K extends keyof Events>(
    name: K,
    receive: (event: Events[K]) => void,
  ): Promise<Stop>;
}

// The Tauri 2.13 shell injects these APIs. This grants no IPC permissions:
// the native capability still permits only the fixed commands and event listeners.
interface Tauri {
  core: {
    invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
  };
  event: {
    listen<T>(
      name: string,
      receive: (event: { payload: T }) => void,
    ): Promise<Stop>;
  };
}

function tauri(): Tauri {
  const bridge = (window as Window & { __TAURI__?: Tauri }).__TAURI__;
  if (!bridge) throw new Error('Native bridge unavailable');
  return bridge;
}

let hintQueue = Promise.resolve();

export const nativeClient: NativeClient = {
  async backgroundStatus() {
    return tauri().core.invoke('background_status');
  },
  async removeBackgroundService() {
    await tauri().core.invoke('remove_background_service');
  },
  async setupBackgroundService() {
    await tauri().core.invoke('setup_background_service');
  },
  async openLoginItems() {
    await tauri().core.invoke('open_login_items');
  },
  async connectionInfo() {
    return tauri().core.invoke('connection_info');
  },
  async startService() {
    return tauri().core.invoke('start_service');
  },
  async releaseUpdate(offerId) {
    return tauri().core.invoke('release_update', offerId ? { offerId } : {});
  },
  async cancelUpdate() {
    return tauri().core.invoke('cancel_update');
  },
  async resumeUpdate() {
    await tauri().core.invoke('resume_update');
  },
  async openReleaseChangelog() {
    await tauri().core.invoke('open_release_changelog');
  },
  async replacementDisplay() {
    return tauri().core.invoke('replacement_display');
  },
  async installedHealth() {
    return tauri().core.invoke('installed_health');
  },
  async showInApplications() {
    await tauri().core.invoke('show_in_applications');
  },
  async openSource(url) {
    await tauri().core.invoke('open_source', { url });
  },
  async openSourcePlace(url) {
    await tauri().core.invoke('open_source_place', { url });
  },
  async openMarkdownLink(url) {
    await tauri().core.invoke('open_markdown_link', { url });
  },
  async openSlackSetup() {
    return tauri().core.invoke('open_slack_setup');
  },
  updateShortcutHints(hints) {
    hintQueue = hintQueue
      .then(() => tauri().core.invoke<void>('update_shortcut_hints', hints))
      .catch(() => {});
    return hintQueue;
  },
  async setAppIcon(icon, accent) {
    await tauri().core.invoke('set_app_icon', { icon, accent });
  },
  async listen(name, receive) {
    return tauri().event.listen<Parameters<typeof receive>[0]>(
      name,
      ({ payload }) => receive(payload),
    );
  },
};
