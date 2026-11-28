/** Serialize guarded sends with local preference changes for the same owner. */
const tails = new Map<string, Promise<void>>();

export async function withReadPreferenceOwnerLock<T>(owner: string, action: () => Promise<T>): Promise<T> {
  const previous = tails.get(owner) ?? Promise.resolve();
  let release!: () => void;
  const completed = new Promise<void>((resolve) => { release = resolve; });
  const tail = previous.catch(() => {}).then(() => completed);
  tails.set(owner, tail);
  await previous.catch(() => {});
  try {
    return await action();
  } finally {
    release();
    if (tails.get(owner) === tail) tails.delete(owner);
  }
}
