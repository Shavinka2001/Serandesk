import { appIcon } from '@/lib/app-icon';

/**
 * The installed app's icons, named in `app/manifest.ts`:
 *
 *   /pwa-icon/192           the home-screen icon
 *   /pwa-icon/512           the splash screen and store-sized icon
 *   /pwa-icon/maskable-512  for Android's shaped icons, the mark inside the safe zone
 *
 * Built once at build time; anything else is a 404.
 */
const VARIANTS = {
  '192': { size: 192, mark: 0.62 },
  '512': { size: 512, mark: 0.62 },
  'maskable-512': { size: 512, mark: 0.46 },
} as const;

type Variant = keyof typeof VARIANTS;

export const dynamicParams = false;

export function generateStaticParams() {
  return Object.keys(VARIANTS).map((variant) => ({ variant }));
}

export async function GET(_request: Request, { params }: { params: Promise<{ variant: string }> }) {
  const { variant } = await params;
  const spec = VARIANTS[variant as Variant];
  if (!spec) return new Response('Not found', { status: 404 });
  return appIcon(spec.size, spec.mark);
}
