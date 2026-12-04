import { ImageResponse } from 'next/og';

/**
 * The SeranDesk app icon: the ivory mark on deep lagoon, drawn from the same
 * paths as the wordmark's mark (`app/components/brand.tsx`).
 *
 * `markRatio` is how much of the square the mark fills. A "maskable" icon is
 * cropped by Android to a circle or squircle, so its mark sits inside the
 * middle 60%; a plain icon may fill more.
 */
export const ICON_BACKGROUND = '#173f3c';
export const ICON_FOREGROUND = '#f7f4ec';

export function appIcon(size: number, markRatio: number): ImageResponse {
  const mark = Math.round(size * markRatio);
  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: ICON_BACKGROUND,
      }}
    >
      <svg
        width={mark}
        height={mark}
        viewBox="0 0 32 32"
        fill="none"
        stroke={ICON_FOREGROUND}
        strokeWidth={1.7}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M12 4.5v3M20 4.5v3" />
        <path d="M5.5 25.5V16a10.5 10.5 0 0 1 21 0v9.5z" />
        <path d="M5.5 18.5h21" />
        <path d="M11 22h.01M16 22h.01M21 22h.01" strokeWidth={2.6} />
        <path d="M16 28.5h.01" strokeWidth={3} />
      </svg>
    </div>,
    { width: size, height: size },
  );
}
