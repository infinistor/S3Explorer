import { useCallback, useEffect, useRef, useState } from 'react';

import { BrowserService, type Bucket, type Entry } from '../api';
import { errorMessage, isCancelError } from '../lib/errors';
import { sameLocation, type Location } from '../stores/app';

export interface Listing {
  entries: Entry[];
  loading: boolean; // 다음 페이지를 불러오는 중
  complete: boolean; // 마지막 페이지까지 받음
  stopped: boolean; // 사용자가 중지함
  error: string | null;
  pages: number;
  stop: () => void;
  resume: () => void;
}

type Cancellable = { cancel: (cause?: unknown) => void };

/**
 * 현재 위치의 폴더·객체를 1,000개 단위 페이지로 끝까지 이어서 불러온다.
 * 버킷이 비어 있으면 버킷 목록을 폴더 항목처럼 돌려준다.
 * 위치가 바뀌거나 언마운트되면 진행 중인 요청을 취소한다.
 */
export function useListing(location: Location | null, reloadKey: number): Listing {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [loading, setLoading] = useState(false);
  const [complete, setComplete] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pages, setPages] = useState(0);

  const runRef = useRef(0); // 현재 실행 번호. 바뀌면 이전 루프는 결과를 버린다.
  const callRef = useRef<Cancellable | null>(null);
  const tokenRef = useRef('');
  // 새로고침(같은 위치)일 때는 첫 페이지가 올 때까지 기존 목록을 보여 주고, 첫 페이지로 통째로 교체한다
  const replaceNextRef = useRef(false);
  const prevLocationRef = useRef<Location | null>(null);

  const loop = useCallback(async (loc: Location, run: number) => {
    setLoading(true);
    setStopped(false);
    try {
      if (!loc.bucket) {
        const call = BrowserService.ListBuckets(loc.profileId);
        callRef.current = call;
        const buckets: Bucket[] = (await call) ?? [];
        if (runRef.current !== run) return;
        replaceNextRef.current = false;
        setEntries(
          buckets.map((b) => ({
            key: b.name,
            name: b.name,
            isFolder: true,
            size: 0,
            lastModified: b.creationDate,
            etag: '',
            storageClass: '',
          })),
        );
        setPages(1);
        setComplete(true);
        return;
      }

      for (;;) {
        const call = BrowserService.ListObjects(loc.profileId, loc.bucket, loc.prefix, tokenRef.current);
        callRef.current = call;
        const page = await call;
        if (runRef.current !== run) return;
        const items = page.entries ?? [];
        if (replaceNextRef.current) {
          replaceNextRef.current = false;
          setEntries(items);
        } else {
          setEntries((prev) => (prev.length ? prev.concat(items) : items));
        }
        setPages((n) => n + 1);
        tokenRef.current = page.nextToken;
        if (!page.nextToken) {
          setComplete(true);
          return;
        }
      }
    } catch (err) {
      if (runRef.current === run && !isCancelError(err)) setError(errorMessage(err));
    } finally {
      if (runRef.current === run) {
        setLoading(false);
        callRef.current = null;
      }
    }
  }, []);

  useEffect(() => {
    const run = ++runRef.current;
    callRef.current?.cancel();
    tokenRef.current = '';
    const same = sameLocation(prevLocationRef.current, location);
    prevLocationRef.current = location;
    replaceNextRef.current = same;
    if (!same) setEntries([]);
    setPages(0);
    setComplete(false);
    setStopped(false);
    setError(null);
    if (location) loop(location, run);
    return () => {
      runRef.current++;
      callRef.current?.cancel();
    };
  }, [location, reloadKey, loop]);

  const stop = useCallback(() => {
    runRef.current++;
    callRef.current?.cancel();
    callRef.current = null;
    setLoading(false);
    setStopped(true);
  }, []);

  const resume = useCallback(() => {
    if (!location || complete) return;
    const run = ++runRef.current;
    setError(null);
    loop(location, run);
  }, [location, complete, loop]);

  return { entries, loading, complete, stopped, error, pages, stop, resume };
}
