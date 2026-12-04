import { useEffect, useRef, useState } from 'react';
import { Button, Group, Modal, Stack, Text, TextInput } from '@mantine/core';

import { errorMessage } from '../../lib/errors';
import { t } from '../../i18n';

export interface NamePrompt {
  title: string;
  label: string;
  initial?: string;
  description?: string;
  placeholder?: string;
  confirmLabel?: string;
  // 형식 오류 메시지를 반환하면 저장 버튼을 막는다
  validate?: (value: string) => string | null;
  // 실패하면 오류를 던진다 (모달에 표시)
  onSubmit: (value: string) => Promise<void>;
}

export function NameModal({ prompt, onClose }: { prompt: NamePrompt | null; onClose: () => void }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!prompt) return;
    setValue(prompt.initial ?? '');
    setError(null);
    // 확장자 앞까지만 선택해 바로 이름을 바꿀 수 있게 한다
    setTimeout(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      const v = prompt.initial ?? '';
      const dot = v.lastIndexOf('.');
      el.setSelectionRange(0, dot > 0 ? dot : v.length);
    }, 50);
  }, [prompt]);

  if (!prompt) return null;
  const invalid = prompt.validate?.(value) ?? null;

  const submit = async () => {
    if (invalid) return;
    setBusy(true);
    setError(null);
    try {
      await prompt.onSubmit(value);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened onClose={onClose} title={<Text fw={600}>{prompt.title}</Text>} size="md">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Stack gap="sm">
          <TextInput
            ref={inputRef}
            label={prompt.label}
            description={prompt.description}
            placeholder={prompt.placeholder}
            value={value}
            onChange={(e) => setValue(e.currentTarget.value)}
            error={(value && invalid) || error}
          />
          <Group justify="flex-end" gap="xs">
            <Button variant="subtle" onClick={onClose}>
              {t('취소')}
            </Button>
            <Button type="submit" loading={busy} disabled={!!invalid}>
              {prompt.confirmLabel ?? t('확인')}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

// 폴더·파일 이름 한 단계 검사 (Go의 objects.ValidateName과 같은 규칙)
export function validateObjectName(v: string): string | null {
  if (!v.trim()) return t('이름을 입력하세요');
  if (v.includes('/')) return t('이름에 / 를 쓸 수 없습니다');
  if (v === '.' || v === '..') return t('. 또는 .. 은 이름으로 쓸 수 없습니다');
  return null;
}

// S3 버킷 이름 규칙 (Go의 objects.ValidateBucketName과 같은 규칙)
export function validateBucketName(v: string): string | null {
  if (v.length < 3 || v.length > 63) return t('버킷 이름은 3~63자여야 합니다');
  if (!/^[a-z0-9.-]+$/.test(v)) return t('영문 소문자·숫자·하이픈(-)·마침표(.)만 쓸 수 있습니다');
  if (!/^[a-z0-9].*[a-z0-9]$/.test(v)) return t('영문 소문자나 숫자로 시작하고 끝나야 합니다');
  if (v.includes('..')) return t('마침표를 연속으로 쓸 수 없습니다');
  return null;
}
