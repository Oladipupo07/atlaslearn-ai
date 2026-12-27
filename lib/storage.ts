/**
 * Namespaces localStorage keys per authenticated user so switching accounts
 * on a shared browser never mixes budgets, chats, streaks, or linked accounts.
 * Guest mode uses the base un-namespaced keys for backward compatibility.
 */
export function scopedKey(baseKey: string, userId?: string | null): string {
  return userId ? `${baseKey}__u_${userId}` : baseKey;
}

export function getScopedItem(
  baseKey: string,
  userId?: string | null
): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(scopedKey(baseKey, userId));
  } catch {
    return null;
  }
}

export function setScopedItem(
  baseKey: string,
  value: string,
  userId?: string | null
): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(scopedKey(baseKey, userId), value);
  } catch {
    // Ignore quota or private-browsing storage errors
  }
}

export function removeScopedItem(
  baseKey: string,
  userId?: string | null
): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(scopedKey(baseKey, userId));
  } catch {
    // Ignore storage errors
  }
}

/**
 * Returns all daily budget date keys ("YYYY-MM-DD") belonging solely to the
 * active scope (either guest or the specified Firebase user ID).
 */
export function listScopedBudgetDates(userId?: string | null): string[] {
  if (typeof window === "undefined") return [];
  const prefix = "atlaslearn_budget_";
  const suffix = userId ? `_income__u_${userId}` : "_income";
  const dates: string[] = [];

  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key || !key.startsWith(prefix) || !key.endsWith(suffix)) continue;
    const dateKey = key.slice(prefix.length, key.length - suffix.length);
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
      dates.push(dateKey);
    }
  }

  return dates.sort();
}
