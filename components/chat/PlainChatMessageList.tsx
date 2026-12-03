import {
  FlashList,
  type FlashListRef,
  type ListRenderItemInfo,
} from '@shopify/flash-list';
import { memo, useCallback, useEffect, type ReactElement, type ReactNode, type RefObject } from 'react';
import type { MessageType } from './types';
import { recomputeFlashListViewability } from './flash-list-viewability';

const START_RENDERING_FROM_BOTTOM = Object.freeze({
  startRenderingFromBottom: true,
  autoscrollToBottomThreshold: 0.1,
  animateAutoScrollToBottom: true,
});

export type PlainChatMessageListProps = {
  routeKey: string;
  listRef: RefObject<FlashListRef<MessageType> | null>;
  messages: MessageType[];
  renderItem: (info: { item: MessageType; index: number; journalBoundaryBefore?: boolean; journalBoundaryAfter?: boolean }) => ReactElement | null;
  getItemType: (item: MessageType) => string;
  keyExtractor: (item: MessageType) => string;
  contentContainerStyle: any;
  header: ReactNode | (() => ReactNode);
  empty: ReactNode;
  onScroll: any;
  onStartReached: () => void;
  onContentSizeChange: (width: number, height: number) => void;
  onLayout: (event: any) => void;
  onScrollBeginDrag: () => void;
  onScrollEndDrag: () => void;
  onMomentumScrollBegin: () => void;
  onMomentumScrollEnd: () => void;
  onViewableItemsChanged: any;
  viewabilityConfig: any;
};

/**
 * Presentational virtualized message list.
 *
 * FlashList owns cell recycling while messages remain in chronological order.
 * Starting from the bottom avoids measuring every older attachment before the
 * latest messages become visible, and item types prevent incompatible media
 * rows from sharing a recycle pool.
 */
export const PlainChatMessageList = memo(function PlainChatMessageList({
  routeKey, listRef, messages, renderItem, getItemType, keyExtractor,
  contentContainerStyle, header, empty, onScroll, onStartReached,
  onContentSizeChange, onLayout, onScrollBeginDrag, onScrollEndDrag,
  onMomentumScrollBegin, onMomentumScrollEnd, onViewableItemsChanged,
  viewabilityConfig,
}: PlainChatMessageListProps) {
  const renderMessageItem = useCallback(
    ({ item, index }: ListRenderItemInfo<MessageType>) =>
      renderItem({ item, index }),
    [renderItem],
  );
  useEffect(() => {
    // FlashList can retain its previous viewability result when a new row is
    // appended without a scroll event. Run after the new data has committed so
    // the parent receives viewability for the mounted row, not the prior list.
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      console.info(`[chat][public-read] list-commit ${JSON.stringify({
        branch: 'plain',
        rows: messages.length,
        refReady: Boolean(listRef.current),
        canRecompute: typeof listRef.current?.recomputeViewableItems === 'function',
      })}`);
    }
    // The ref can be ready one native layout pass before FlashList's layout
    // cache. A later content-size/scroll refresh will retry if this returns
    // false; the transient must not take down the Chat screen.
    recomputeFlashListViewability(listRef.current);
  }, [listRef, messages]);

  return (
    <FlashList
      key={routeKey}
      ref={listRef}
      data={messages}
      renderItem={renderMessageItem}
      getItemType={getItemType}
      keyExtractor={keyExtractor}
      contentContainerStyle={contentContainerStyle}
      ListHeaderComponent={header as any}
      ListEmptyComponent={empty as any}
      showsVerticalScrollIndicator={false}
      bounces={false}
      alwaysBounceVertical={false}
      overScrollMode="never"
      maintainVisibleContentPosition={START_RENDERING_FROM_BOTTOM}
      onScroll={onScroll}
      scrollEventThrottle={16}
      onStartReached={onStartReached}
      onStartReachedThreshold={0.08}
      onContentSizeChange={onContentSizeChange}
      onLayout={onLayout}
      onScrollBeginDrag={onScrollBeginDrag}
      onScrollEndDrag={onScrollEndDrag}
      onMomentumScrollBegin={onMomentumScrollBegin}
      onMomentumScrollEnd={onMomentumScrollEnd}
      onViewableItemsChanged={onViewableItemsChanged}
      viewabilityConfig={viewabilityConfig}
    />
  );
});
