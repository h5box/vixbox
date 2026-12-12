// localStorage 包一层：隐私模式下读写都可能抛，拿不到就用默认值，不影响这一次生成

export function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const value = JSON.parse(raw) as unknown;
    const sameShape = typeof value === typeof fallback
      && Array.isArray(value) === Array.isArray(fallback) && (value === null) === (fallback === null);
    return sameShape ? (value as T) : fallback;
  } catch {
    return fallback;
  }
}

export function save(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* 写不进去就算了 */
  }
}
