import { create } from 'zustand';
import { Events } from '@wailsio/runtime';

import { TransferKind, TransferService, TransferState, TransferUpdate, type Batch, type Snapshot } from '../api';
import { useAppStore } from './app';

interface TransfersState {
  batches: Batch[];
  active: number;
  panelOpen: boolean;
  setPanelOpen: (open: boolean) => void;
}

export const useTransfers = create<TransfersState>((set) => ({
  batches: [],
  active: 0,
  panelOpen: false,
  setPanelOpen: (panelOpen) => set({ panelOpen }),
}));

export function isActiveState(s: TransferState): boolean {
  return s === TransferState.StatePreparing || s === TransferState.StateQueued || s === TransferState.StateRunning;
}

let started = false;

/**
 * Go의 transfer:update 이벤트를 구독해 스토어를 갱신한다. 앱 시작 시 한 번 호출한다.
 * 업로드가 끝나면 현재 보고 있는 폴더가 영향을 받는 경우 목록을 새로고침한다.
 */
export function startTransferSync() {
  if (started) return;
  started = true;

  const prevState = new Map<string, TransferState>();
  // initial=true는 앱 시작 시 받은 기존 상태라 완료 처리를 하지 않는다.
  const apply = (snap: Snapshot, initial = false) => {
    const batches = snap.batches ?? [];
    for (const b of batches) {
      const before = prevState.get(b.id);
      const finishedNow = !isActiveState(b.state) && (before === undefined ? !initial : isActiveState(before));
      // 작은 작업은 알림 간격(0.25초) 안에 끝나 진행 중 상태를 못 볼 수 있으므로, 처음 보는 끝난 작업도 완료로 처리한다
      if (finishedNow) onFinished(b);
      prevState.set(b.id, b.state);
    }
    useTransfers.setState({ batches, active: snap.active });
  };

  Events.On(TransferUpdate, (ev) => apply(ev.data));
  TransferService.Snapshot()
    .then((s) => apply(s, true))
    .catch(() => {});
}

// 업로드·복사·이동·삭제가 끝났을 때 현재 보고 있는 버킷이 영향을 받으면 목록을 새로고침한다.
function onFinished(b: Batch) {
  if (b.kind === TransferKind.KindDownload) return;
  const { location, reload } = useAppStore.getState();
  if (!location || location.profileId !== b.profileId) return;
  if (location.bucket === b.bucket || location.bucket === b.dstBucket) reload();
}
