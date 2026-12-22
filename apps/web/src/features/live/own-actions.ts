/** What the owner has just done on this screen: its own result is already on it, so no pop-up repeats it. */
const done = new Map<string, number>();

export const markOwn = (key: string): void => void done.set(key, Date.now());

export const wasOwn = (key: string, windowMs = 15_000): boolean => Date.now() - (done.get(key) ?? -Infinity) < windowMs;
