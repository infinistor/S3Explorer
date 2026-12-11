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
  /** 버전 표시: 끝까지 불러오지 않고 resume(더 불러오기)할 때마다 한 페이지씩 받는다 */
  onDemand: boolean;
  stop: () => void;
  /** 중지했거나 필요할 때 다음 페이지를 이어서 받는다. 불러오는 중이거나 끝까지 받았으면 아무것도 안 한다 */
  resume: () => void;
}

type Cancellable = { cancel: (cause?: unknown) => void };

/**
 * 현재 위치의 폴더·객체를 1,000개 단위 페이지로 끝까지 이어서 불러온다.
 * 버킷이 비어 있으면 버킷 목록을 폴더 항목처럼 돌려준다.
 * versions가 true면 객체마다 모든 버전과 삭제 표시를 함께 불러온다. 이때는 행 수가 객체 수의 몇 배가 될 수 있어
 * 첫 페이지만 받고, 이후는 resume을 부를 때마다 한 페이지씩 받는다.
 * 위치가 바뀌거나 언마운트되면 진행 중인 요청을 취소한다.
 */
export function useListing(location: Location | null, reloadKey: number, versions = false): Listing {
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
  const prevVersionsRef = useRef(versions);
  const pagesRef = useRef(0); // 지금까지 받은 페이지 수 (새로고침 때 같은 만큼 다시 받기 위해)
  const loadingRef = useRef(false);
  const completeRef = useRef(false);
  // 버전 표시를 새로고침할 때는 받던 페이지만큼 모은 뒤 한 번에 바꾼다 (목록이 줄었다 늘며 스크롤이 튀지 않게)
  const bufferRef = useRef<Entry[] | null>(null);
  // 모아 둔 것을 목록에 반영한다. 중지·실패 때도 불러 받은 데까지 보여 준다 (다음 페이지 토큰과 목록이 어긋나지 않게)
  const flush = useCallback(() => {
    const buf = bufferRef.current;
    bufferRef.current = null;
    if (!buf || buf.length === 0) return;
    replaceNextRef.current = false;
    setEntries(buf);
  }, []);

  // want: 이번에 받을 최대 페이지 수 (Infinity면 끝까지)
  const loop = useCallback(async (loc: Location, run: number, withVersions: boolean, want: number) => {
    setLoading(true);
    loadingRef.current = true;
    setStopped(false);
    bufferRef.current = replaceNextRef.current && Number.isFinite(want) ? [] : null;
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
        completeRef.current = true;
        return;
      }

      for (let got = 1; ; got++) {
        const call = (withVersions ? BrowserService.ListObjectVersions : BrowserService.ListObjects)(
          loc.profileId,
          loc.bucket,
          loc.prefix,
          tokenRef.current,
        );
        callRef.current = call;
        const page = await call;
        if (runRef.current !== run) return;
        const items = page.entries ?? [];
        const buf = bufferRef.current;
        if (buf) {
          bufferRef.current = buf.length ? buf.concat(items) : items;
        } else if (replaceNextRef.current) {
          replaceNextRef.current = false;
          setEntries(items);
        } else {
          setEntries((prev) => (prev.length ? prev.concat(items) : items));
        }
        pagesRef.current++;
        setPages(pagesRef.current);
        tokenRef.current = page.nextToken;
        if (!page.nextToken) {
          flush();
          setComplete(true);
          completeRef.current = true;
          return;
        }
        if (got >= want) {
          flush();
          return;
        }
      }
    } catch (err) {
      if (runRef.current === run) flush();
      if (runRef.current === run && !isCancelError(err)) setError(errorMessage(err));
    } finally {
      if (runRef.current === run) {
        setLoading(false);
        loadingRef.current = false;
        callRef.current = null;
      }
    }
  }, [flush]);

  useEffect(() => {
    const run = ++runRef.current;
    bufferRef.current = null;
    callRef.current?.cancel();
    tokenRef.current = '';
    // 버전 표시를 켜고 끄면 항목 모양이 달라지므로 새 위치처럼 비우고 다시 불러온다
    const same = sameLocation(prevLocationRef.current, location) && prevVersionsRef.current === versions;
    prevLocationRef.current = location;
    prevVersionsRef.current = versions;
    replaceNextRef.current = same;
    if (!same) setEntries([]);
    // 버전 표시: 처음엔 한 페이지, 새로고침이면 받아 둔 페이지 수만큼
    const want = versions ? (same ? Math.max(1, pagesRef.current) : 1) : Infinity;
    pagesRef.current = 0;
    setPages(0);
    setComplete(false);
    completeRef.current = false;
    setStopped(false);
    setError(null);
    if (location) loop(location, run, versions, want);
    return () => {
      runRef.current++;
      callRef.current?.cancel();
    };
  }, [location, reloadKey, versions, loop]);

  const stop = useCallback(() => {
    runRef.current++;
    callRef.current?.cancel();
    callRef.current = null;
    flush();
    setLoading(false);
    loadingRef.current = false;
    setStopped(true);
  }, [flush]);

  const resume = useCallback(() => {
    if (!location || completeRef.current || loadingRef.current) return;
    const run = ++runRef.current;
    setError(null);
    loop(location, run, versions, versions ? 1 : Infinity);
  }, [location, versions, loop]);

  return { entries, loading, complete, stopped, error, pages, onDemand: versions, stop, resume };
}
