/** Names accepted for account-scoped staged uploads are always one path segment. */
export function safeChatUploadFileName(fileName: string, fallback: string): string {
  const sanitized = fileName
    .replace(/[^\w.\-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 120);
  return !sanitized || sanitized === '.' || sanitized === '..' ? fallback : sanitized;
}

/**
 * Validate the exact shapes created by old and current staging code. This is
 * only a path-boundary check: it does not establish exclusive file ownership.
 */
export function isChatStagedUploadPath(root: string, uri: string): boolean {
  if (!root || !root.endsWith('/') || !uri.startsWith(root)) return false;
  const parts = uri.slice(root.length).split('/');
  if (parts.length !== 2 && parts.length !== 3) return false;
  if (!parts.every((part) => part !== '.' && part !== '..' && /^[\w.\-]+$/.test(part))) return false;
  const operationId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  // Avoid treating an operation directory as a legacy flat file.
  return parts.length === 3 ? operationId.test(parts[1]) : !operationId.test(parts[1]);
}
