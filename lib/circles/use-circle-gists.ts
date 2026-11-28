import { useCallback, useRef, useState } from 'react';

import type { RelationshipGist } from '@/features/relationship-gists/domain/relationship-gist';

/** An authoritative empty list must not be replaced by late snapshot hydration. */
export function useCircleGists() {
  const [gists, setGists] = useState<RelationshipGist[]>([]);
  const hasPublishedRef = useRef(false);
  const liveRevisionRef = useRef(0);
  const publish = useCallback((items: RelationshipGist[], source: 'network' | 'cache' = 'network') => {
    hasPublishedRef.current = true;
    if (source === 'network') liveRevisionRef.current += 1;
    setGists(items);
  }, []);
  const hydrate = useCallback((items: RelationshipGist[], preserveExisting: boolean, replacePublished = false) => {
    if (hasPublishedRef.current && !replacePublished) return;
    setGists((previous) => preserveExisting && previous.length ? previous : items);
  }, []);
  const getLiveRevision = useCallback(() => liveRevisionRef.current, []);
  return { gists, publish, hydrate, getLiveRevision };
}
