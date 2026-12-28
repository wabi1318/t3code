/**
 * Waits for a lock that every window and tab of this app shares, and returns its release.
 * Origins without the Web Locks API, such as plain http over a LAN address, get no lock, and
 * so does a page whose request is refused, rather than waiting forever.
 */
export function acquireSharedLock(name: string): Promise<() => void> {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (locks === undefined) return Promise.resolve(() => undefined);
  return new Promise((acquired) => {
    locks
      .request(name, () => new Promise<void>((release) => acquired(() => release())))
      .catch(() => acquired(() => undefined));
  });
}
