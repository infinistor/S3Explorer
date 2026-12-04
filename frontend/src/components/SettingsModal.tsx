import { useEffect } from 'react';
import { Button, Group, Modal, NumberInput, Radio, Select, Stack, Text } from '@mantine/core';
import { useForm } from '@mantine/form';
import { notifications } from '@mantine/notifications';

import { Conflict, DetailPosition, Language, PreviewMode, type Settings } from '../api';
import { t, useLang } from '../i18n';
import { errorMessage } from '../lib/errors';
import { useSettings } from '../stores/settings';

interface Props {
  opened: boolean;
  onClose: () => void;
}

export function SettingsModal({ opened, onClose }: Props) {
  const settings = useSettings((s) => s.settings);
  const save = useSettings((s) => s.save);
  const lang = useLang((s) => s.lang);
  const form = useForm<Settings>({ mode: 'controlled', initialValues: settings });

  useEffect(() => {
    if (opened) form.setValues(settings);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened]);

  const submit = async (v: Settings) => {
    try {
      await save(v);
      notifications.show({ color: 'green', message: t('설정을 저장했습니다') });
      onClose();
    } catch (err) {
      notifications.show({ color: 'red', title: t('저장 실패'), message: errorMessage(err) });
    }
  };

  return (
    <Modal opened={opened} onClose={onClose} title={<Text fw={600}>{t('설정')}</Text>} size="md">
      <form onSubmit={form.onSubmit(submit)}>
        <Stack gap="sm">
          <Text size="sm" fw={600}>
            {t('전송')}
          </Text>
          <NumberInput
            label={t('동시에 전송할 파일 수')}
            description={t('작은 파일이 많을 때 늘리면 빨라집니다')}
            min={1}
            max={16}
            clampBehavior="strict"
            {...form.getInputProps('fileConcurrency')}
          />
          <NumberInput
            label={t('파일당 동시 파트 수')}
            description={t('큰 파일 하나를 여러 연결로 나눠 보냅니다')}
            min={1}
            max={16}
            clampBehavior="strict"
            {...form.getInputProps('partConcurrency')}
          />
          <NumberInput
            label={t('파트 크기 (MiB)')}
            description={t('이보다 큰 파일은 멀티파트로 전송합니다 (5 ~ 512)')}
            min={5}
            max={512}
            clampBehavior="strict"
            {...form.getInputProps('partSizeMiB')}
          />
          <Radio.Group
            label={t('같은 이름이 이미 있으면')}
            description={t('업로드는 묻지 않고 이 방식으로 바로 올립니다. 다운로드·복사·이동 창에서는 처음 선택된 값입니다.')}
            {...form.getInputProps('defaultConflict')}
          >
            <Group mt={6}>
              <Radio value={Conflict.ConflictOverwrite} label={t('덮어쓰기')} />
              <Radio value={Conflict.ConflictSkip} label={t('건너뛰기')} />
              <Radio value={Conflict.ConflictRename} label={t('이름 바꿔 저장 (예: 파일 (1).txt)')} />
            </Group>
          </Radio.Group>
          {form.values.defaultConflict !== Conflict.ConflictOverwrite && (
            <Text size="xs" c="dimmed">
              {t('업로드할 때 파일마다 같은 이름이 있는지 확인하므로 파일이 많으면 시작이 조금 느려질 수 있습니다.')}
            </Text>
          )}
          <Text size="xs" c="dimmed">
            {t('변경한 값은 다음에 시작하는 파일부터 적용됩니다.')}
          </Text>
          <Text size="sm" fw={600} mt="xs">
            {t('화면')}
          </Text>
          <Select
            label={lang === 'en' ? t('언어') : `${t('언어')} (Language)`}
            allowDeselect={false}
            data={[
              { value: Language.LanguageSystem, label: t('시스템 언어 따름') },
              { value: Language.LanguageKorean, label: '한국어' }, // i18n-ignore
              { value: Language.LanguageEnglish, label: 'English' },
            ]}
            {...form.getInputProps('language')}
          />
          <Radio.Group
            label={t('상세 정보 위치')}
            description={t('버킷·객체 정보를 보여 줄 패널 위치')}
            {...form.getInputProps('detailPosition')}
          >
            <Group mt={6}>
              <Radio value={DetailPosition.DetailRight} label={t('오른쪽')} />
              <Radio value={DetailPosition.DetailBottom} label={t('아래')} />
            </Group>
          </Radio.Group>
          <Radio.Group
            label={t('미리보기')}
            description={t('상세 정보 패널이 열려 있을 때 파일 내용을 보여 주는 방식. AWS는 받은 데이터 양만큼 전송 요금이 붙습니다.')}
            {...form.getInputProps('previewMode')}
          >
            <Group mt={6}>
              <Radio value={PreviewMode.PreviewAuto} label={t('파일을 고르면 바로 보기')} />
              <Radio value={PreviewMode.PreviewManual} label={t('[미리보기]를 눌러야 보기')} />
            </Group>
          </Radio.Group>
          <NumberInput
            label={t('이미지·PDF 자동 미리보기 한도 (MiB)')}
            description={t('이보다 큰 파일은 바로 받지 않고 [그래도 보기]를 보여 줍니다. 텍스트는 앞부분 1MiB만 먼저 받습니다. (1 ~ 200)')}
            min={1}
            max={200}
            clampBehavior="strict"
            {...form.getInputProps('previewLimitMiB')}
          />
          <Group justify="flex-end" gap="xs">
            <Button variant="subtle" onClick={onClose}>
              {t('취소')}
            </Button>
            <Button type="submit">{t('저장')}</Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
