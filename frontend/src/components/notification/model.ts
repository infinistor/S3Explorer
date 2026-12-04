// 이벤트 알림: AWS CLI 형식 JSON(get-bucket-notification-configuration) ↔ 편집용 값
// 대상 종류(SNS·SQS·Lambda)마다 목록이 나뉘어 있지만 화면에서는 한 목록으로 다룬다. 저장은 Go의 PutBucketConfig(notification)가 검사·전송한다.

import { t, tk } from '../../i18n';

export type NotifKind = 'SNS' | 'SQS' | 'Lambda';

export interface NotifRule {
  raw: Record<string, unknown>;
  kind: NotifKind;
  id: string;
  arn: string;
  events: string[];
  prefix: string;
  suffix: string;
}

export interface NotifDoc {
  rules: NotifRule[];
  eventBridge: boolean;
}

type Obj = Record<string, unknown>;

const KEYS: Record<NotifKind, { list: string; arn: string }> = {
  SNS: { list: 'TopicConfigurations', arn: 'TopicArn' },
  SQS: { list: 'QueueConfigurations', arn: 'QueueArn' },
  Lambda: { list: 'LambdaFunctionConfigurations', arn: 'LambdaFunctionArn' },
};

export const KIND_LABELS: Record<NotifKind, string> = {
  SNS: tk('SNS 주제'),
  SQS: tk('SQS 대기열'),
  Lambda: tk('Lambda 함수'),
};

export const ARN_EXAMPLES: Record<NotifKind, string> = {
  SNS: 'arn:aws:sns:ap-northeast-2:123456789012:my-topic',
  SQS: 'arn:aws:sqs:ap-northeast-2:123456789012:my-queue',
  Lambda: 'arn:aws:lambda:ap-northeast-2:123456789012:function:my-function',
};

/** 이벤트 종류 (AWS 콘솔의 구분). 첫 항목은 그 종류 전체(*) */
export const EVENT_GROUPS: { label: string; events: [string, string][] }[] = [
  {
    label: tk('객체 생성'),
    events: [
      ['s3:ObjectCreated:*', tk('모든 생성 이벤트')],
      ['s3:ObjectCreated:Put', 'Put'],
      ['s3:ObjectCreated:Post', 'Post'],
      ['s3:ObjectCreated:Copy', 'Copy'],
      ['s3:ObjectCreated:CompleteMultipartUpload', tk('멀티파트 업로드 완료')],
    ],
  },
  {
    label: tk('객체 삭제'),
    events: [
      ['s3:ObjectRemoved:*', tk('모든 삭제 이벤트')],
      ['s3:ObjectRemoved:Delete', tk('영구 삭제')],
      ['s3:ObjectRemoved:DeleteMarkerCreated', tk('삭제 표시 생성')],
    ],
  },
  {
    label: tk('객체 복원 (아카이브)'),
    events: [
      ['s3:ObjectRestore:*', tk('모든 복원 이벤트')],
      ['s3:ObjectRestore:Post', tk('복원 시작')],
      ['s3:ObjectRestore:Completed', tk('복원 완료')],
      ['s3:ObjectRestore:Delete', tk('복원 사본 만료')],
    ],
  },
  {
    label: tk('객체 태그'),
    events: [
      ['s3:ObjectTagging:*', tk('모든 태그 이벤트')],
      ['s3:ObjectTagging:Put', tk('태그 추가·변경')],
      ['s3:ObjectTagging:Delete', tk('태그 삭제')],
    ],
  },
  {
    label: tk('수명 주기'),
    events: [
      ['s3:LifecycleExpiration:*', tk('모든 만료 이벤트')],
      ['s3:LifecycleExpiration:Delete', tk('만료 삭제')],
      ['s3:LifecycleExpiration:DeleteMarkerCreated', tk('만료 삭제 표시 생성')],
      ['s3:LifecycleTransition', tk('스토리지 클래스 전환')],
    ],
  },
  {
    label: tk('복제'),
    events: [
      ['s3:Replication:*', tk('모든 복제 이벤트')],
      ['s3:Replication:OperationFailedReplication', tk('복제 실패')],
      ['s3:Replication:OperationMissedThreshold', tk('기준 시간 초과')],
      ['s3:Replication:OperationReplicatedAfterThreshold', tk('기준 시간 후 복제')],
      ['s3:Replication:OperationNotTracked', tk('추적 안 됨')],
    ],
  },
  {
    label: tk('기타'),
    events: [
      ['s3:ObjectAcl:Put', tk('ACL 변경')],
      ['s3:IntelligentTiering', tk('Intelligent-Tiering 보관 계층 이동')],
      ['s3:ReducedRedundancyLostObject', tk('RRS 객체 손실')],
    ],
  },
];

// 이벤트 → [종류 라벨, 이벤트 라벨]. 번역은 표시할 때 한다
const EVENT_LABELS = new Map(EVENT_GROUPS.flatMap((g) => g.events.map(([e, l]) => [e, [g.label, l]] as const)));

export function eventLabel(e: string): string {
  const l = EVENT_LABELS.get(e);
  return l ? `${t(l[0])} · ${t(l[1])}` : e;
}

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

function filterValue(raw: Obj, name: string): string {
  const key = (raw.Filter as Obj | undefined)?.Key as Obj | undefined;
  const rules = Array.isArray(key?.FilterRules) ? (key!.FilterRules as Obj[]) : [];
  const r = rules.find((x) => typeof x.Name === 'string' && x.Name.toLowerCase() === name);
  return typeof r?.Value === 'string' ? r.Value : '';
}

export function parseDoc(text: string): NotifDoc {
  const doc: Obj = text ? JSON.parse(text) : {};
  const rules: NotifRule[] = [];
  for (const kind of Object.keys(KEYS) as NotifKind[]) {
    const list = doc[KEYS[kind].list];
    for (const raw of Array.isArray(list) ? (list as Obj[]) : []) {
      rules.push({
        raw,
        kind,
        id: typeof raw.Id === 'string' ? raw.Id : '',
        arn: typeof raw[KEYS[kind].arn] === 'string' ? (raw[KEYS[kind].arn] as string) : '',
        events: strs(raw.Events),
        prefix: filterValue(raw, 'prefix'),
        suffix: filterValue(raw, 'suffix'),
      });
    }
  }
  return { rules, eventBridge: doc.EventBridgeConfiguration != null };
}

const MANAGED = ['Id', 'TopicArn', 'QueueArn', 'LambdaFunctionArn', 'Events', 'Filter'];

function toRaw(r: NotifRule): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(r.raw)) if (!MANAGED.includes(k)) out[k] = v;
  if (r.id.trim()) out.Id = r.id.trim();
  out[KEYS[r.kind].arn] = r.arn.trim();
  out.Events = r.events;
  const rules = [
    ...(r.prefix ? [{ Name: 'prefix', Value: r.prefix }] : []),
    ...(r.suffix ? [{ Name: 'suffix', Value: r.suffix }] : []),
  ];
  if (rules.length) out.Filter = { Key: { FilterRules: rules } };
  return out;
}

/** 저장할 JSON. 알림이 하나도 없으면 빈 문자열(= 알림 끄기) */
export function toText(d: NotifDoc): string {
  const doc: Obj = {};
  for (const kind of Object.keys(KEYS) as NotifKind[]) {
    const list = d.rules.filter((r) => r.kind === kind).map(toRaw);
    if (list.length) doc[KEYS[kind].list] = list;
  }
  if (d.eventBridge) doc.EventBridgeConfiguration = {};
  return Object.keys(doc).length ? JSON.stringify(doc, null, 2) : '';
}

export function emptyRule(): NotifRule {
  return { raw: {}, kind: 'SQS', id: '', arn: '', events: ['s3:ObjectCreated:*'], prefix: '', suffix: '' };
}

export function validateRule(r: NotifRule, others: NotifRule[]): string[] {
  const errs: string[] = [];
  if (r.id.length > 255) errs.push(t('이름은 255자 이하여야 합니다.'));
  if (r.id.trim() && others.some((o) => o.id === r.id.trim())) errs.push(t('같은 이름의 알림이 이미 있습니다: {name}', { name: r.id.trim() }));
  if (!r.arn.trim()) errs.push(t('{kind} ARN을 입력하세요.', { kind: t(KIND_LABELS[r.kind]) }));
  else if (!r.arn.trim().startsWith('arn:')) errs.push(t('ARN은 arn: 으로 시작해야 합니다.'));
  if (r.events.length === 0) errs.push(t('알림을 보낼 이벤트를 하나 이상 고르세요.'));
  return errs;
}

/** 목록 표시용: 이벤트 목록을 줄여서 보여 준다 */
export function eventsText(events: string[], max = 2): string {
  if (events.length === 0) return '-';
  const short = events.map((e) => e.replace(/^s3:/, ''));
  return short.length > max
    ? t('{list} 외 {count}개', { list: short.slice(0, max).join(', '), count: short.length - max })
    : short.join(', ');
}
