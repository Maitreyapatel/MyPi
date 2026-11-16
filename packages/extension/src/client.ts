import { commandName, ipc, type IpcOptions } from '@mypi/shared';

/** Talk to the per-context MyPi daemon. Missing socket means MyPi isn't running this Pi. */
export class Daemon {
  constructor(readonly socket: string | undefined) {}
  get available() {
    return Boolean(this.socket);
  }
  call<T = unknown>(path: string, body: unknown = {}, options: IpcOptions = {}): Promise<T> {
    if (!this.socket)
      return Promise.reject(new Error(`MyPi is not running. Start Pi with \`${commandName()}\`.`));
    return ipc<T>(this.socket, path, body, { timeout: 5000, ...options });
  }
  /** Fire-and-forget for lifecycle notifications; failures only matter to the daemon. */
  tell(path: string, body: unknown = {}) {
    void this.call(path, body, { timeout: 2000 }).catch(() => {});
  }
}
