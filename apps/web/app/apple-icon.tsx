import { appIcon } from '@/lib/app-icon';

/** The iPhone and iPad home-screen icon. iOS rounds the corners itself. */
export const size = { width: 180, height: 180 };
export const contentType = 'image/png';

export default function AppleIcon() {
  return appIcon(size.width, 0.6);
}
