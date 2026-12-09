import { useEffect, useState } from 'react';
import {
  Accordion,
  Alert,
  Autocomplete,
  Button,
  Checkbox,
  Group,
  Modal,
  PasswordInput,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  Text,
  TextInput,
} from '@mantine/core';
import { useForm } from '@mantine/form';
import { notifications } from '@mantine/notifications';
import { IconAlertTriangle, IconCircleCheck, IconFolderOpen, IconPlugConnected } from '@tabler/icons-react';
import { Dialogs } from '@wailsio/runtime';

import {
  AuthMode,
  ChecksumMode,
  Kind,
  ProfileService,
  ProxyMode,
  type ProfileInput,
  type ProfileView,
} from '../api';
import { errorMessage, isCancelError } from '../lib/errors';
import { useAppStore } from '../stores/app';
import { t, tc } from '../i18n';

interface FormValues {
  name: string;
  kind: Kind;
  endpoint: string;
  region: string;
  pathStyle: boolean;
  authMode: AuthMode;
  accessKeyId: string;
  secretKey: string;
  awsProfile: string;
  insecureSkipVerify: boolean;
  caCertPath: string;
  checksumMode: ChecksumMode;
  proxyMode: ProxyMode;
  proxyUrl: string;
  folder: string;
}

const EMPTY: FormValues = {
  name: '',
  kind: Kind.KindCompatible,
  endpoint: '',
  region: '',
  pathStyle: true,
  authMode: AuthMode.AuthKeys,
  accessKeyId: '',
  secretKey: '',
  awsProfile: '',
  insecureSkipVerify: false,
  caCertPath: '',
  checksumMode: ChecksumMode.ChecksumWhenRequired,
  proxyMode: ProxyMode.ProxySystem,
  proxyUrl: '',
  folder: '',
};

function fromProfile(p: ProfileView): FormValues {
  return {
    name: p.name,
    kind: p.kind,
    endpoint: p.endpoint,
    region: p.region,
    pathStyle: p.pathStyle,
    authMode: p.authMode,
    accessKeyId: p.accessKeyId,
    secretKey: '',
    awsProfile: p.awsProfile,
    insecureSkipVerify: p.insecureSkipVerify,
    caCertPath: p.caCertPath,
    checksumMode: p.checksumMode,
    proxyMode: p.proxyMode,
    proxyUrl: p.proxyUrl,
    folder: p.folder,
  };
}

// 스킴 없이 입력한 endpoint 앞에 http:// 또는 https://를 붙인다 (백엔드 profile.WithScheme과 같은 규칙).
// 포트가 443이거나 AWS S3면 https, 그 밖에는 http.
function withScheme(endpoint: string, kind: Kind): string {
  const e = endpoint.trim();
  if (!e || e.includes('://')) return e;
  const https = kind === Kind.KindAWS || /^[^/]*:443(\/|$)/.test(e);
  return (https ? 'https://' : 'http://') + e;
}

function toInput(v: FormValues, editing: ProfileView | null): ProfileInput {
  const { secretKey, ...rest } = v;
  return {
    ...rest,
    endpoint: withScheme(v.endpoint, v.kind),
    id: editing?.id ?? '',
    // 편집 중 비워 두면 기존 Secret Key 유지
    secretKey: editing && secretKey === '' ? null : secretKey,
  };
}

interface Props {
  opened: boolean;
  editing: ProfileView | null; // null이면 새 프로필
  initialFolder?: string; // 새 프로필을 넣을 폴더
  onClose: () => void;
  onSaved: (p: ProfileView) => void;
}

export function ProfileModal({ opened, editing, initialFolder = '', onClose, onSaved }: Props) {
  const folders = useAppStore((s) => s.folders);
  const [awsProfiles, setAwsProfiles] = useState<string[]>([]);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const form = useForm<FormValues>({
    mode: 'controlled',
    initialValues: EMPTY,
    validate: {
      name: (v) => (v.trim() ? null : t('이름을 입력하세요')),
      endpoint: (v, all) => {
        if (!v.trim()) return all.kind === Kind.KindCompatible ? t('Endpoint URL을 입력하세요') : null;
        return /^https?:\/\/[^/\s]+/i.test(withScheme(v, all.kind)) ? null : t('http:// 또는 https:// 로 시작해야 합니다');
      },
      accessKeyId: (v, all) =>
        all.authMode === AuthMode.AuthKeys && !v.trim() ? t('Access Key를 입력하세요') : null,
      secretKey: (v, all) =>
        all.authMode === AuthMode.AuthKeys && !editing?.hasSecret && !v ? t('Secret Key를 입력하세요') : null,
      awsProfile: (v, all) =>
        all.authMode === AuthMode.AuthAWSProfile && !v ? t('AWS 프로필을 선택하세요') : null,
      proxyUrl: (v, all) =>
        all.proxyMode === ProxyMode.ProxyCustom && !/^[a-z]+:\/\/\S+/i.test(v.trim())
          ? t('예: http://proxy.example.com:3128')
          : null,
    },
  });

  useEffect(() => {
    if (!opened) return;
    form.setValues(editing ? fromProfile(editing) : { ...EMPTY, folder: initialFolder });
    form.resetDirty();
    form.clearErrors();
    setTestResult(null);
    ProfileService.AWSProfiles()
      .then((names) => setAwsProfiles(names ?? []))
      .catch(() => setAwsProfiles([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, editing, initialFolder]);

  const v = form.getValues();
  const isAWS = v.kind === Kind.KindAWS;
  const endpointResolved = withScheme(v.endpoint, v.kind);
  const endpointPreview =
    endpointResolved !== v.endpoint.trim() && /^https?:\/\/[^/\s]+/i.test(endpointResolved) ? endpointResolved : '';

  const runTest = async () => {
    if (form.validate().hasErrors) return;
    setTesting(true);
    setTestResult(null);
    try {
      const r = await ProfileService.Test(toInput(form.getValues(), editing));
      setTestResult({ ok: true, text: t('연결 성공: 버킷 {count}개 ({ms}ms)', { count: r.bucketCount, ms: r.elapsedMs }) });
    } catch (err) {
      if (!isCancelError(err)) setTestResult({ ok: false, text: errorMessage(err) });
    } finally {
      setTesting(false);
    }
  };

  const save = async (values: FormValues) => {
    setSaving(true);
    try {
      const saved = await ProfileService.Save(toInput(values, editing));
      notifications.show({ color: 'green', message: t('"{name}" 연결을 저장했습니다', { name: saved.name }) });
      onSaved(saved);
    } catch (err) {
      notifications.show({ color: 'red', title: t('저장 실패'), message: errorMessage(err) });
    } finally {
      setSaving(false);
    }
  };

  const browseCA = async () => {
    try {
      const path = await Dialogs.OpenFile({
        Title: t('CA 인증서 선택'),
        CanChooseFiles: true,
        Filters: [
          { DisplayName: t('인증서 (*.pem, *.crt, *.cer)'), Pattern: '*.pem;*.crt;*.cer' },
          { DisplayName: t('모든 파일'), Pattern: '*.*' },
        ],
      });
      if (path) form.setFieldValue('caCertPath', path);
    } catch (err) {
      notifications.show({ color: 'red', message: errorMessage(err) });
    }
  };

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={<Text fw={600}>{editing ? t('연결 편집') : t('새 연결')}</Text>}
      size="lg"
      closeOnClickOutside={false}
    >
      <form onSubmit={form.onSubmit(save)}>
        <Stack gap="sm">
          <Group grow align="flex-end">
            <TextInput label={t('이름')} placeholder={t('예: 운영 스토리지')} withAsterisk {...form.getInputProps('name')} />
            <SegmentedControl
              data={[
                { value: Kind.KindCompatible, label: t('S3 호환 스토리지') },
                { value: Kind.KindAWS, label: 'AWS S3' },
              ]}
              {...form.getInputProps('kind')}
            />
          </Group>

          <Autocomplete
            label={t('폴더')}
            description={t('사이드바에서 이 연결을 묶을 폴더입니다. 없는 이름을 쓰면 새 폴더를 만듭니다.')}
            placeholder={t('폴더 없음')}
            data={folders.map((f) => f.name)}
            clearable
            {...form.getInputProps('folder')}
          />

          <TextInput
            label="Endpoint URL"
            placeholder={isAWS ? t('비워 두면 AWS 기본 endpoint 사용') : t('storage.example.com:8080 (http:// 생략 가능)')}
            withAsterisk={!isAWS}
            // 스킴을 생략했으면 실제로 연결할 주소를 미리 보여 준다 (저장할 때 이 값으로 바뀜)
            description={
              endpointPreview ? t('{url} 로 연결합니다', { url: endpointPreview }) : undefined
            }
            {...form.getInputProps('endpoint')}
          />

          <Group grow align="center">
            <TextInput
              label="Region"
              placeholder={isAWS ? t('us-east-1 (버킷별 리전은 자동 조회)') : 'us-east-1'}
              {...form.getInputProps('region')}
            />
            <Switch
              mt={24}
              label={t('Path-style 주소 사용 (host/버킷/키)')}
              {...form.getInputProps('pathStyle', { type: 'checkbox' })}
            />
          </Group>

          <Group gap="sm" wrap="nowrap">
            <Text size="sm" fw={500} style={{ flexShrink: 0 }}>
              {t('인증')}
            </Text>
            <SegmentedControl
              fullWidth
              style={{ flex: 1 }}
              data={[
                { value: AuthMode.AuthKeys, label: t('Access Key 입력') },
                { value: AuthMode.AuthAWSProfile, label: t('AWS 프로필 (~/.aws)') },
              ]}
              {...form.getInputProps('authMode')}
            />
          </Group>

          {v.authMode === AuthMode.AuthKeys ? (
            <Group grow align="flex-start">
              <TextInput label="Access Key" withAsterisk {...form.getInputProps('accessKeyId')} />
              <PasswordInput
                label="Secret Key"
                withAsterisk={!editing?.hasSecret}
                placeholder={editing?.hasSecret ? t('변경하지 않으려면 비워 두세요') : ''}
                {...form.getInputProps('secretKey')}
              />
            </Group>
          ) : (
            <Select
              label={t('AWS 프로필')}
              placeholder={awsProfiles.length ? t('프로필 선택') : t('~/.aws 에 프로필이 없습니다')}
              data={awsProfiles}
              searchable
              withAsterisk
              {...form.getInputProps('awsProfile')}
            />
          )}

          <Accordion variant="contained" chevronPosition="left">
            <Accordion.Item value="advanced">
              <Accordion.Control>
                <Text size="sm">{t('고급 설정 (TLS, 프록시, 체크섬)')}</Text>
              </Accordion.Control>
              <Accordion.Panel>
                <Stack gap="sm">
                  <Group align="flex-end" gap="xs">
                    <TextInput
                      style={{ flex: 1 }}
                      label={t('사용자 CA 인증서')}
                      description={t('사내 CA로 서명된 HTTPS endpoint에 사용합니다 (PEM)')}
                      placeholder="C:\certs\company-ca.pem"
                      {...form.getInputProps('caCertPath')}
                    />
                    <Button variant="default" leftSection={<IconFolderOpen size={16} />} onClick={browseCA}>
                      {t('찾기')}
                    </Button>
                  </Group>
                  <Checkbox
                    label={t('TLS 인증서 검증 건너뛰기 (자체 서명 인증서용, 보안상 권장하지 않음)')}
                    color="orange"
                    {...form.getInputProps('insecureSkipVerify', { type: 'checkbox' })}
                  />
                  <Group grow align="flex-start">
                    <Select
                      label={t('프록시')}
                      allowDeselect={false}
                      data={[
                        { value: ProxyMode.ProxySystem, label: t('환경 변수 (HTTPS_PROXY 등)') },
                        { value: ProxyMode.ProxyNone, label: tc('proxy', '사용 안 함') },
                        { value: ProxyMode.ProxyCustom, label: t('직접 지정') },
                      ]}
                      {...form.getInputProps('proxyMode')}
                    />
                    <TextInput
                      label={t('프록시 URL')}
                      placeholder="http://proxy:3128"
                      disabled={v.proxyMode !== ProxyMode.ProxyCustom}
                      {...form.getInputProps('proxyUrl')}
                    />
                  </Group>
                  <Select
                    label={t('요청 체크섬')}
                    allowDeselect={false}
                    description={t('업로드가 실패하는 호환 스토리지는 \'필요할 때만\'을 사용하세요')}
                    data={[
                      { value: ChecksumMode.ChecksumWhenRequired, label: t('필요할 때만 (호환성 우선, 기본값)') },
                      { value: ChecksumMode.ChecksumWhenSupported, label: t('지원되는 모든 요청 (AWS SDK 기본값)') },
                    ]}
                    {...form.getInputProps('checksumMode')}
                  />
                </Stack>
              </Accordion.Panel>
            </Accordion.Item>
          </Accordion>

          {testResult && (
            <Alert
              color={testResult.ok ? 'green' : 'red'}
              icon={testResult.ok ? <IconCircleCheck size={18} /> : <IconAlertTriangle size={18} />}
            >
              {testResult.text}
            </Alert>
          )}

          <Group justify="space-between" mt="xs">
            <Button
              variant="default"
              leftSection={<IconPlugConnected size={16} />}
              loading={testing}
              onClick={runTest}
            >
              {t('연결 테스트')}
            </Button>
            <Group gap="xs">
              <Button variant="subtle" onClick={onClose}>
                {t('취소')}
              </Button>
              <Button type="submit" loading={saving}>
                {t('저장')}
              </Button>
            </Group>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
