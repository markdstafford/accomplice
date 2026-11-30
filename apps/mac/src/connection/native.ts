export interface ConnectionInfo {
  baseUrl: string;
  secret: string | null;
}

export type PowerEvent = 'will-sleep' | 'did-wake';
type Stop = () => void;
type Events = { 'service-power': PowerEvent; 'open-settings': null };

export interface NativeClient {
  connectionInfo(): Promise<ConnectionInfo>;
  startService(): Promise<void>;
  openSlackSetup?(): Promise<void>;
  listen<K extends keyof Events>(
    name: K,
    receive: (event: Events[K]) => void,
  ): Promise<Stop>;
}

// The Tauri 2.13 shell injects these APIs. This grants no IPC permissions:
// the native capability still permits only the fixed commands and event listeners.
interface Tauri {
  core: { invoke<T>(command: string): Promise<T> };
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

export const nativeClient: NativeClient = {
  async connectionInfo() {
    return tauri().core.invoke('connection_info');
  },
  async startService() {
    return tauri().core.invoke('start_service');
  },
  async openSlackSetup() {
    return tauri().core.invoke('open_slack_setup');
  },
  async listen(name, receive) {
    return tauri().event.listen<Parameters<typeof receive>[0]>(
      name,
      ({ payload }) => receive(payload),
    );
  },
};
