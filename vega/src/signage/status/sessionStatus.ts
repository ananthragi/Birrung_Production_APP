/**
 * The one SessionStatusManager the app uses.
 *
 * It has to be shared: the login screen asks it whether a queued sign-out still has to reach
 * the server before a new sign-in may go ahead, and the player records the sign-in and the
 * sign-out into the same queue. Two instances would each hold their own in-flight chain over
 * the same stored queue, which is exactly the race the queue exists to avoid.
 *
 * Android gets this from SessionStatusManager.get(context), a process-wide singleton. Same
 * thing, built lazily so nothing touches storage until a screen actually needs it.
 */
import { CURRENT } from '../../config.ts';
import { asyncKeyValueStore } from '../playlist/asyncKeyValueStore.ts';
import { kvStatusStore } from './kvStatusStore.ts';
import { loginStatusApi } from './loginStatusApi.ts';
import { SessionStatusManager } from './sessionStatusManager.ts';

const doFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => fetch(url, init);

let instance: SessionStatusManager | null = null;

export function sessionStatus(): SessionStatusManager {
  if (instance === null) {
    instance = new SessionStatusManager(
      kvStatusStore(asyncKeyValueStore('sessionStatus')),
      loginStatusApi(doFetch, CURRENT),
    );
  }
  return instance;
}
