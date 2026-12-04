import type { MetadataRoute } from 'next';
import { ICON_BACKGROUND } from '@/lib/app-icon';

/**
 * What makes SeranDesk installable: on a phone, "Add to Home Screen" gives
 * it its own icon and opens it full screen, without the browser's bar.
 *
 * It opens on `/`, which sends a signed-in person straight to their
 * workspace and anyone else to sign in.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: 'SeranDesk',
    short_name: 'SeranDesk',
    description: 'The front desk for your villa: bookings, check-in, bills and guest messages.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: '#f7f4ec',
    theme_color: ICON_BACKGROUND,
    categories: ['business', 'productivity', 'travel'],
    icons: [
      { src: '/pwa-icon/192', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/pwa-icon/512', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/pwa-icon/maskable-512', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
