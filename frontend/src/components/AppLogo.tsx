/** 앱 아이콘(build/appicon.png)과 같은 모양의 로고 */
export function AppLogo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 256 256" aria-hidden>
      <rect x="8" y="8" width="240" height="240" rx="52" fill="#1e293b" />
      <path d="M128 170 L212 132 L212 150 L128 188 L44 150 L44 132 Z" fill="#c2410c" />
      <path d="M128 132 L212 94 L212 112 L128 150 L44 112 L44 94 Z" fill="#ea580c" />
      <path d="M128 56 L212 94 L128 132 L44 94 Z" fill="#fb923c" />
    </svg>
  );
}
