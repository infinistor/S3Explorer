import '@mantine/core/styles.css';
import '@mantine/notifications/styles.css';
import 'mantine-contextmenu/styles.css';
import './lang-fonts.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MantineProvider } from '@mantine/core';
import { ModalsProvider } from '@mantine/modals';
import { Notifications } from '@mantine/notifications';
import { ContextMenuProvider } from 'mantine-contextmenu';

import App from './App';
import { useLang } from './i18n';
import { theme } from './theme';

// 언어를 바꾸면 앱을 새로 그린다(문구는 렌더링할 때 t()로 정해지므로). 탭·위치·전송 상태는 전역 스토어에 있어 유지된다.
function Root() {
  const lang = useLang((s) => s.lang);
  return <App key={lang} />;
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <MantineProvider theme={theme} defaultColorScheme="auto">
      <ContextMenuProvider>
        <ModalsProvider>
          <Notifications position="bottom-right" />
          <Root />
        </ModalsProvider>
      </ContextMenuProvider>
    </MantineProvider>
  </StrictMode>,
);
