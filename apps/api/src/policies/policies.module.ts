import { Module } from '@nestjs/common';
import { MembershipsModule } from '../memberships/memberships.module.js';
import { BusinessPolicy } from './business.policy.js';
import { OnboardingPolicy } from './onboarding.policy.js';
import { PlatformPolicy } from './platform.policy.js';

/**
 * Policies are plain providers; the authorization module discovers any class
 * marked with @Policy() and validates every @Can() reference at bootstrap.
 */
@Module({
  imports: [MembershipsModule],
  providers: [BusinessPolicy, OnboardingPolicy, PlatformPolicy],
  exports: [BusinessPolicy, OnboardingPolicy, PlatformPolicy],
})
export class PoliciesModule {}
