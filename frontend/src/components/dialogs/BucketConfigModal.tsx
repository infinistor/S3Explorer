import { useEffect, useState } from 'react';
import { Alert, Button, Group, JsonInput, Loader, Modal, Stack, Text } from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';

import { ConfigKind, ObjectService } from '../../api';
import { errorMessage, isCancelError } from '../../lib/errors';
import { t, tk, tc } from '../../i18n';

export interface BucketConfigTarget {
  profileId: string;
  bucket: string;
  kind: ConfigKind;
}

const TITLES: Record<string, string> = {
  [ConfigKind.ConfigPolicy]: tk('버킷 정책'),
  [ConfigKind.ConfigCORS]: tk('CORS 규칙'),
  [ConfigKind.ConfigLifecycle]: tk('수명 주기 규칙'),
  [ConfigKind.ConfigReplication]: tk('복제 규칙'),
  [ConfigKind.ConfigInventory]: tk('인벤토리 설정'),
  [ConfigKind.ConfigWebsite]: tk('정적 웹 사이트 호스팅'),
  [ConfigKind.ConfigNotification]: tk('이벤트 알림'),
};

const HELP: Record<string, string> = {
  [ConfigKind.ConfigWebsite]:
    tk('AWS CLI(get-bucket-website)와 같은 형식입니다. IndexDocument(호스팅) 또는 RedirectAllRequestsTo(모든 요청 리디렉션) 중 하나가 필요합니다.'),
  [ConfigKind.ConfigNotification]:
    tk('AWS CLI(get-bucket-notification-configuration)와 같은 형식입니다. 대상마다 ARN과 Events가 필요하고, Filter의 이름은 prefix·suffix입니다. EventBridgeConfiguration: {}가 있으면 EventBridge로도 보냅니다.'),
  [ConfigKind.ConfigPolicy]: tk('IAM 정책 JSON입니다. "Statement"가 있어야 합니다.'),
  [ConfigKind.ConfigCORS]:
    tk('AWS CLI(get-bucket-cors)와 같은 형식입니다. 규칙마다 AllowedOrigins·AllowedMethods(GET, PUT, POST, DELETE, HEAD)가 필요합니다.'),
  [ConfigKind.ConfigLifecycle]:
    tk('AWS CLI(get-bucket-lifecycle-configuration)와 같은 형식입니다. Filter를 비우면 버킷 전체에 적용됩니다.'),
  [ConfigKind.ConfigReplication]:
    tk('AWS CLI(get-bucket-replication)와 같은 형식입니다. 원본·대상 버킷 모두 버전 관리가 켜져 있어야 합니다. Role(IAM 역할 ARN)이 필요하고, Filter·DeleteMarkerReplication·Priority를 비우면 기본값(전체 대상, 삭제 표시 복제 안 함, 순서대로)으로 채웁니다.'),
  [ConfigKind.ConfigInventory]:
    tk('버킷의 인벤토리 설정 전체를 목록으로 편집합니다(설정마다 AWS CLI get-bucket-inventory-configuration 형식). 저장하면 목록의 설정은 저장되고 목록에서 뺀 Id는 삭제됩니다. IsEnabled·IncludedObjectVersions·Schedule을 비우면 사용·현재 버전·매일로 채웁니다.'),
};

function example(kind: ConfigKind, bucket: string): string {
  switch (kind) {
    case ConfigKind.ConfigWebsite:
      return JSON.stringify({ IndexDocument: { Suffix: 'index.html' }, ErrorDocument: { Key: 'error.html' } }, null, 2);
    case ConfigKind.ConfigNotification:
      return JSON.stringify(
        {
          QueueConfigurations: [
            {
              Id: 'new-images',
              QueueArn: 'arn:aws:sqs:ap-northeast-2:123456789012:my-queue',
              Events: ['s3:ObjectCreated:*'],
              Filter: { Key: { FilterRules: [{ Name: 'prefix', Value: 'images/' }, { Name: 'suffix', Value: '.jpg' }] } },
            },
          ],
        },
        null,
        2,
      );
    case ConfigKind.ConfigPolicy:
      return JSON.stringify(
        {
          Version: '2012-10-17',
          Statement: [
            {
              Sid: 'PublicRead',
              Effect: 'Allow',
              Principal: '*',
              Action: ['s3:GetObject'],
              Resource: [`arn:aws:s3:::${bucket}/*`],
            },
          ],
        },
        null,
        2,
      );
    case ConfigKind.ConfigCORS:
      return JSON.stringify(
        {
          CORSRules: [
            {
              AllowedOrigins: ['https://example.com'],
              AllowedMethods: ['GET', 'PUT'],
              AllowedHeaders: ['*'],
              ExposeHeaders: ['ETag'],
              MaxAgeSeconds: 3000,
            },
          ],
        },
        null,
        2,
      );
    case ConfigKind.ConfigReplication:
      return JSON.stringify(
        {
          Role: 'arn:aws:iam::123456789012:role/s3-replication',
          Rules: [
            {
              ID: 'replicate-all',
              Status: 'Enabled',
              Priority: 1,
              Filter: { Prefix: '' },
              DeleteMarkerReplication: { Status: 'Disabled' },
              Destination: { Bucket: 'arn:aws:s3:::destination-bucket', StorageClass: 'STANDARD' },
            },
          ],
        },
        null,
        2,
      );
    case ConfigKind.ConfigInventory:
      return JSON.stringify(
        {
          InventoryConfigurations: [
            {
              Id: 'daily-inventory',
              IsEnabled: true,
              IncludedObjectVersions: 'Current',
              Schedule: { Frequency: 'Daily' },
              Destination: {
                S3BucketDestination: { Bucket: 'arn:aws:s3:::inventory-bucket', Format: 'CSV', Prefix: `inventory/${bucket}` },
              },
              OptionalFields: ['Size', 'LastModifiedDate', 'StorageClass', 'ETag'],
            },
          ],
        },
        null,
        2,
      );
    default:
      return JSON.stringify(
        {
          Rules: [
            { ID: 'expire-logs', Status: 'Enabled', Filter: { Prefix: 'logs/' }, Expiration: { Days: 30 } },
            {
              ID: 'abort-incomplete-uploads',
              Status: 'Enabled',
              Filter: { Prefix: '' },
              AbortIncompleteMultipartUpload: { DaysAfterInitiation: 7 },
            },
          ],
        },
        null,
        2,
      );
  }
}

interface Props {
  target: BucketConfigTarget | null;
  onClose: () => void;
  onSaved: () => void;
}

/** 버킷 정책·CORS·수명 주기를 JSON으로 편집한다 */
export function BucketConfigModal({ target, onClose, onSaved }: Props) {
  const [original, setOriginal] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!target) return;
    setOriginal(null);
    setText('');
    setLoadError(null);
    setSaveError(null);
    const call = ObjectService.GetBucketConfig(target.profileId, target.bucket, target.kind);
    call
      .then((cfg) => {
        setOriginal(cfg);
        setText(cfg);
      })
      .catch((err) => {
        if (!isCancelError(err)) setLoadError(errorMessage(err));
      });
    return () => {
      void call.cancel();
    };
  }, [target]);

  if (!target) return null;
  const title = TITLES[target.kind] ? t(TITLES[target.kind]) : target.kind;
  const loading = original === null && !loadError;
  const changed = original !== null && text.trim() !== original.trim();

  const save = async (value: string) => {
    setSaving(true);
    setSaveError(null);
    try {
      await ObjectService.PutBucketConfig(target.profileId, target.bucket, target.kind, value);
      notifications.show({
        color: 'green',
        message: value.trim() ? t('{title}을(를) 저장했습니다', { title }) : t('{title}을(를) 삭제했습니다', { title }),
      });
      onSaved();
      onClose();
    } catch (err) {
      setSaveError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const remove = () =>
    modals.openConfirmModal({
      title: t('{title} 삭제', { title }),
      children: (
        <Text size="sm">
          {t('버킷 "{bucket}"의 {title}을(를) 모두 삭제합니다.', { bucket: target.bucket, title })}
        </Text>
      ),
      labels: { confirm: t('삭제'), cancel: t('취소') },
      confirmProps: { color: 'red' },
      onConfirm: () => void save(''),
    });

  const format = () => {
    try {
      setText(JSON.stringify(JSON.parse(text), null, 2));
      setSaveError(null);
    } catch (err) {
      setSaveError(t('JSON 형식 오류: {error}', { error: errorMessage(err) }));
    }
  };

  return (
    <Modal opened onClose={onClose} size="xl" title={<Text fw={600}>{t('{title} 편집 · {bucket}', { title, bucket: target.bucket })}</Text>}>
      <Stack gap="sm">
        <Text size="xs" c="dimmed">
          {HELP[target.kind] && t(HELP[target.kind])} {t('내용을 모두 지우고 저장하면 설정이 삭제됩니다.')}
        </Text>
        {loadError && <Alert color="red">{loadError}</Alert>}
        {loading ? (
          <Group gap="xs">
            <Loader size="sm" />
            <Text size="sm" c="dimmed">
              {t('현재 설정을 불러오는 중…')}
            </Text>
          </Group>
        ) : (
          <JsonInput
            value={text}
            onChange={setText}
            autosize
            minRows={12}
            maxRows={24}
            placeholder={original === '' ? t('설정이 없습니다. [예시 넣기]로 시작할 수 있습니다.') : undefined}
            styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)', fontSize: 13 } }}
            spellCheck={false}
            data-autofocus
          />
        )}
        {saveError && (
          <Alert color="red" title={t('저장하지 못했습니다')} style={{ whiteSpace: 'pre-wrap' }}>
            {saveError}
          </Alert>
        )}
        <Group justify="space-between">
          <Group gap="xs">
            <Button size="xs" variant="default" disabled={loading} onClick={() => setText(example(target.kind, target.bucket))}>
              {t('예시 넣기')}
            </Button>
            <Button size="xs" variant="default" disabled={loading || !text.trim()} onClick={format}>
              {tc('json', '정리')}
            </Button>
          </Group>
          <Group gap="xs">
            {original !== null && original !== '' && (
              <Button variant="subtle" color="red" disabled={saving} onClick={remove}>
                {t('설정 삭제')}
              </Button>
            )}
            <Button variant="subtle" onClick={onClose}>
              {t('취소')}
            </Button>
            <Button loading={saving} disabled={loading || !changed} onClick={() => void save(text)}>
              {t('저장')}
            </Button>
          </Group>
        </Group>
      </Stack>
    </Modal>
  );
}
