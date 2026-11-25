// Go 서비스 호출 오류를 화면에 보여 줄 문자열로 바꾼다.
export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    return String((err as { message: unknown }).message);
  }
  return String(err);
}

// CancellablePromise를 취소해서 생긴 오류인지 여부. 취소는 사용자에게 알리지 않는다.
export function isCancelError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === 'CancelError' || err.name === 'CancelledRejectionError')
  );
}
