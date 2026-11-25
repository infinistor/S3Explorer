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
  const apply = (snap: Snapshot) => {
    const batches = snap.batches ?? [];
    for (const b of batches) {
      const before = prevState.get(b.id);
      if (before && isActiveState(before) && !isActiveState(b.state)) onFinished(b);
      prevState.set(b.id, b.state);
    }
    useTransfers.setState({ batches, active: snap.active });
  };

  Events.On(TransferUpdate, (ev) => apply(ev.data));
  TransferService.Snapshot()
    .then(apply)
    .catch(() => {});
}

function onFinished(b: Batch) {
  if (b.kind !== TransferKind.KindUpload) return;
  const { location, reload } = useAppStore.getState();
  if (!location || location.profileId !== b.profileId || location.bucket !== b.bucket) return;
  // 업로드 대상이 현재 폴더이거나 그 하위면 새로고침
  if (b.prefix.startsWith(location.prefix) || location.prefix.startsWith(b.prefix)) reload();
}
