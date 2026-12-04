// 정적 웹 사이트 호스팅 설정 창. 저장 형식은 AWS CLI(get-bucket-website)와 같은 JSON이고 Go의 PutBucketConfig(website)가 검사·전송한다.
import { useEffect, useState } from 'react';
import { Alert, Button, Group, JsonInput, Loader, Radio, Select, Stack, Text, TextInput } from '@mantine/core';

import { ConfigKind, ObjectService } from '../../api';
import { errorMessage, isCancelError } from '../../lib/errors';
import { SettingModal, type BucketTarget } from '../dialogs/SettingsDialogs';
import { t } from '../../i18n';

type Obj = Record<string, unknown>;

interface Form {
  mode: 'host' | 'redirect';
  index: string;
  error: string;
  host: string;
  protocol: string; // same = 요청과 같음
  rules: string; // RoutingRules JSON 배열, 없으면 ''
}

const RULES_EXAMPLE = JSON.stringify(
  [{ Condition: { KeyPrefixEquals: 'docs/' }, Redirect: { ReplaceKeyPrefixWith: 'documents/' } }],
  null,
  2,
);

function parse(text: string): Form {
  const doc: Obj = text ? JSON.parse(text) : {};
  const redirect = doc.RedirectAllRequestsTo as Obj | undefined;
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  return {
    mode: redirect ? 'redirect' : 'host',
    index: str((doc.IndexDocument as Obj | undefined)?.Suffix) || 'index.html',
    error: str((doc.ErrorDocument as Obj | undefined)?.Key),
    host: str(redirect?.HostName),
    protocol: str(redirect?.Protocol) || 'same',
    rules: Array.isArray(doc.RoutingRules) && doc.RoutingRules.length ? JSON.stringify(doc.RoutingRules, null, 2) : '',
  };
}

function toText(f: Form): string {
  if (f.mode === 'redirect') {
    return JSON.stringify({ RedirectAllRequestsTo: { HostName: f.host.trim(), ...(f.protocol !== 'same' ? { Protocol: f.protocol } : {}) } });
  }
  const doc: Obj = { IndexDocument: { Suffix: f.index.trim() } };
  if (f.error.trim()) doc.ErrorDocument = { Key: f.error.trim() };
  if (f.rules.trim()) {
    let rules: unknown;
    try {
      rules = JSON.parse(f.rules);
    } catch {
      throw new Error(t('라우팅 규칙이 올바른 JSON이 아닙니다.'));
    }
    if (!Array.isArray(rules)) throw new Error(t('라우팅 규칙은 [ ... ] 형식의 목록이어야 합니다.'));
    if (rules.length) doc.RoutingRules = rules;
  }
  return JSON.stringify(doc);
}

interface Props {
  target: BucketTarget;
  onClose: () => void;
  onSaved: () => void;
}

export function WebsiteModal({ target, onClose, onSaved }: Props) {
  const [form, setForm] = useState<Form | null>(null);
  const [configured, setConfigured] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    const call = ObjectService.GetBucketConfig(target.profileId, target.bucket, ConfigKind.ConfigWebsite);
    call
      .then((text) => {
        setConfigured(!!text);
        setForm(parse(text));
      })
      .catch((err) => {
        if (!isCancelError(err)) setLoadError(errorMessage(err));
      });
    return () => {
      void call.cancel();
    };
  }, [target]);

  const set = (patch: Partial<Form>) => setForm((prev) => (prev ? { ...prev, ...patch } : prev));
  const invalid = !form || (form.mode === 'host' ? !form.index.trim() : !form.host.trim());

  return (
    <SettingModal
      title={t('정적 웹 사이트 호스팅 · {bucket}', { bucket: target.bucket })}
      onClose={onClose}
      saveDisabled={invalid}
      onSave={async () => {
        await ObjectService.PutBucketConfig(target.profileId, target.bucket, ConfigKind.ConfigWebsite, toText(form!));
        onSaved();
        return t('정적 웹 사이트 호스팅 설정을 저장했습니다');
      }}
      extra={(run, busy) =>
        configured && (
          <Button
            variant="subtle"
            color="red"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await ObjectService.PutBucketConfig(target.profileId, target.bucket, ConfigKind.ConfigWebsite, '');
                onSaved();
                return t('정적 웹 사이트 호스팅을 껐습니다');
              })
            }
          >
            {t('호스팅 끄기')}
          </Button>
        )
      }
    >
      {loadError && <Alert color="red">{loadError}</Alert>}
      {!form && !loadError && (
        <Group gap="xs">
          <Loader size="sm" />
          <Text size="sm" c="dimmed">
            {t('설정을 불러오는 중…')}
          </Text>
        </Group>
      )}
      {form && (
        <Stack gap="sm">
          <Text size="xs" c="dimmed">
            {t('버킷의 객체를 웹 사이트로 제공합니다. 누구나 보게 하려면 퍼블릭 액세스 차단을 풀고, 객체 읽기(s3:GetObject)를 허용하는 버킷 정책이 필요합니다.')}
          </Text>
          <Radio.Group value={form.mode} onChange={(v) => set({ mode: v as Form['mode'] })}>
            <Group gap="lg">
              <Radio value="host" label={t('정적 웹 사이트 호스팅')} />
              <Radio value="redirect" label={t('모든 요청을 다른 호스트로 리디렉션')} />
            </Group>
          </Radio.Group>

          {form.mode === 'host' ? (
            <>
              <TextInput
                label={t('인덱스 문서')}
                description={t('폴더 주소(…/)로 요청하면 보여 줄 문서입니다.')}
                placeholder="index.html"
                value={form.index}
                onChange={(e) => set({ index: e.currentTarget.value })}
                data-autofocus
              />
              <TextInput
                label={t('오류 문서 (선택)')}
                description={t('404 등 오류일 때 보여 줄 객체 키입니다.')}
                placeholder="error.html"
                value={form.error}
                onChange={(e) => set({ error: e.currentTarget.value })}
              />
              <JsonInput
                label={t('리디렉션 규칙 (선택)')}
                description={t('AWS 콘솔의 리디렉션 규칙과 같은 JSON 목록입니다. 비우면 규칙 없음.')}
                placeholder={RULES_EXAMPLE}
                value={form.rules}
                onChange={(v) => set({ rules: v })}
                autosize
                minRows={4}
                maxRows={14}
                formatOnBlur
                styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)', fontSize: 12 } }}
              />
            </>
          ) : (
            <>
              <TextInput
                label={t('리디렉션할 호스트 이름')}
                placeholder="www.example.com"
                value={form.host}
                onChange={(e) => set({ host: e.currentTarget.value })}
                data-autofocus
              />
              <Select
                label={t('프로토콜')}
                w={220}
                value={form.protocol}
                allowDeselect={false}
                onChange={(v) => set({ protocol: v ?? 'same' })}
                data={[
                  { value: 'same', label: t('요청과 같음') },
                  { value: 'http', label: 'http' },
                  { value: 'https', label: 'https' },
                ]}
              />
            </>
          )}
        </Stack>
      )}
    </SettingModal>
  );
}
