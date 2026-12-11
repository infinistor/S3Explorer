import type { Entry } from '../api';

// 긴 버전 ID는 앞뒤만 보여 준다 (전체는 툴팁·복사)
export function shortVersionId(id: string) {
  return id.length > 16 ? `${id.slice(0, 8)}…${id.slice(-6)}` : id;
}

/**
 * 버전 표시 목록에서 일반 객체처럼 다룰 수 없는 줄인지: 이전 버전, 또는 삭제 표시(현재 버전이어도).
 * 현재 버전인 실제 객체는 일반 목록과 똑같이 다룬다.
 */
export function isVersionRow(e: Entry): boolean {
  return !!e.versionId && (!e.isLatest || !!e.deleteMarker);
}

/** 객체 밑에 들여 써서 붙는 줄인지(현재 버전이 아닌 버전·삭제 표시) */
export function isOlderVersion(e: Entry): boolean {
  return !!e.versionId && !e.isLatest;
}

/**
 * 선택·행 구분에 쓰는 ID. 일반 항목과 현재 버전은 키 그대로, 버전 줄은 키와 버전 ID를 붙인다.
 * 키에는 NUL 문자가 들어갈 수 없으므로 구분자로 쓴다.
 */
export function entryId(e: Entry): string {
  return isVersionRow(e) ? `${e.key}\u0000${e.versionId}` : e.key;
}

/**
 * 삭제가 버전 영구 삭제로 동작하는지: 버전 표시 목록의 파일 줄(현재 버전 포함)이 하나라도 있으면.
 * 버전 표시를 켠 채 지우는 것은 특정 버전을 지우려는 것이므로 삭제 표시를 더하지 않는다.
 */
export function deletesVersions(targets: Entry[]): boolean {
  return targets.some((e) => !e.isFolder && !!e.versionId);
}

/** 같은 키의 버전들을 현재 버전 먼저, 그다음 최신순으로 */
export function compareVersions(a: Entry, b: Entry): number {
  if (!!a.isLatest !== !!b.isLatest) return a.isLatest ? -1 : 1;
  return a.lastModified < b.lastModified ? 1 : a.lastModified > b.lastModified ? -1 : 0;
}
