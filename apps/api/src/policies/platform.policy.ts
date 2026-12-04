import { Policy } from '@nestjs/authorization';
import type { AuthUser } from '../auth/auth.types.js';

/**
 * Platform-level access, held only by a Super Admin.
 *
 * The flag comes from the user row, which no registration, onboarding or
 * invitation path writes. It is granted deliberately by an operator running
 * `npm run admin:grant`, and only for an account whose address is verified.
 */
@Policy()
export class PlatformPolicy {
  /** List businesses and activate or suspend them. */
  administer(user: AuthUser | null): boolean {
    return user?.isSuperAdmin === true && user.emailVerified === true;
  }
}
