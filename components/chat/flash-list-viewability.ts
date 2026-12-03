import type { FlashListRef } from '@shopify/flash-list';

const TRANSIENT_LAYOUT_ERROR = 'index out of bounds, not enough layouts';

/**
 * FlashList can expose its ref before its native layout cache catches up with
 * newly committed data. Treat only that documented transient as "not ready";
 * unexpected failures must still surface.
 */
export function recomputeFlashListViewability<T>(
  list: FlashListRef<T> | null | undefined,
): boolean {
  if (!list) return false;

  try {
    list.recomputeViewableItems();
    return true;
  } catch (error) {
    if (error instanceof Error && error.message === TRANSIENT_LAYOUT_ERROR) {
      return false;
    }
    throw error;
  }
}
