import { Policy } from '@nestjs/authorization';
import type { AuthUser } from '../auth/auth.types.js';

/**
 * Who may create a business.
 *
 * A verified address is required: it is the only evidence at this point that
 * the person controls the mailbox the workspace will be tied to.
 */
@Policy()
export class OnboardingPolicy {
  createBusiness(user: AuthUser | null): boolean {
    return user !== null && user.emailVerified === true;
  }
}
