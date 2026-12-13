import type { ViewPatch } from '@accomplice/contract';
import type { ActionIdentity } from '@accomplice/store';
import type { DatabaseWorker } from './database-client.js';

export class ViewsHttp {
  constructor(private worker: Pick<DatabaseWorker, 'patchView'>) {}
  patch(action: ActionIdentity, viewId: string, patch: ViewPatch) {
    return this.worker.patchView(action, viewId, patch);
  }
}
