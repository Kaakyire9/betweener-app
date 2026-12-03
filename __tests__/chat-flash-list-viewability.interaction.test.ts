import { recomputeFlashListViewability } from '@/components/chat/flash-list-viewability';
import { describe, expect, it, jest } from '@jest/globals';

describe('FlashList viewability refresh', () => {
  it('reports a ref whose layouts are ready', () => {
    const recomputeViewableItems = jest.fn();

    expect(recomputeFlashListViewability({ recomputeViewableItems } as any)).toBe(true);
    expect(recomputeViewableItems).toHaveBeenCalledTimes(1);
  });

  it('fails closed while the FlashList layout cache catches up', () => {
    const recomputeViewableItems = jest.fn(() => {
      throw new Error('index out of bounds, not enough layouts');
    });

    expect(recomputeFlashListViewability({ recomputeViewableItems } as any)).toBe(false);
  });

  it('does not hide unrelated list failures', () => {
    const failure = new Error('unexpected list failure');
    const recomputeViewableItems = jest.fn(() => {
      throw failure;
    });

    expect(() => recomputeFlashListViewability({ recomputeViewableItems } as any)).toThrow(failure);
  });
});
