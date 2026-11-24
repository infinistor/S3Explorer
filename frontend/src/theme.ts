import { createTheme } from '@mantine/core';

// 앱 전역 Mantine 테마. 데스크톱 앱이라 기본 크기를 조금 촘촘하게 쓴다.
export const theme = createTheme({
  primaryColor: 'blue',
  defaultRadius: 'sm',
  fontFamily:
    '"Segoe UI", "Malgun Gothic", "Noto Sans KR", "Noto Sans", system-ui, -apple-system, sans-serif',
  fontFamilyMonospace: '"Cascadia Mono", Consolas, "DejaVu Sans Mono", monospace',
});
