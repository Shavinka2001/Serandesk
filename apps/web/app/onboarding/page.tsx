'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Button, Field, Notice, Spinner } from '../components/ui';
import { AuthHeading, AuthLayout } from '../components/brand';
import { api, type BusinessType } from '@/lib/api';
import { useSession } from '@/lib/use-session';

/**
 * Business onboarding, for an owner only.
 *
 * Someone who was invited never sees this: accepting an invitation gives them a
 * membership, and the landing logic sends them to that workspace instead.
 */
export default function OnboardingPage() {
  const router = useRouter();
  const { session } = useSession();

  const [name, setName] = useState('');
  const [type, setType] = useState<BusinessType>('VILLA');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (session.state === 'anonymous') router.replace('/login');
    if (session.state === 'signed-in') {
      if (!session.me.user.emailVerified) {
        router.replace('/verify-email');
      } else if (session.me.memberships.length > 0) {
        // Already belongs somewhere; no business to create.
        router.replace(`/app/${session.me.memberships[0].businessId}`);
      }
    }
  }, [session, router]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(null);

    const result = await api.createBusiness({ name, type });

    if (!result.ok) {
      setError(result.error);
      setPending(false);
      return;
    }

    // `created` may be false on a double submit; either way this is the one
    // workspace that belongs to this account.
    router.replace(`/app/${result.data.business.id}`);
  }

  if (session.state === 'loading') {
    return (
      <AuthLayout>
        <Spinner />
      </AuthLayout>
    );
  }

  return (
    <AuthLayout>
      <AuthHeading hint="This is the name your team and your guests will see. You can change it later.">
        Set up your business
      </AuthHeading>

      <form onSubmit={submit} className="flex flex-col gap-6" noValidate>
        <Field
          label="Business name"
          name="name"
          autoComplete="organization"
          required
          placeholder="YARA RETREAT"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />

        <fieldset className="flex flex-col gap-2.5">
          <legend className="mb-1 text-sm font-medium text-ink">What kind of business?</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {(
              [
                { value: 'VILLA', label: 'Villa', hint: 'Rooms and stays' },
                { value: 'RESTAURANT', label: 'Restaurant', hint: 'Covers and orders' },
              ] as const
            ).map((option) => (
              <label
                key={option.value}
                className={`flex cursor-pointer flex-col gap-1 rounded-xl border px-4 py-3.5 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-lagoon ${
                  type === option.value
                    ? 'border-lagoon bg-lagoon/6'
                    : 'border-sand-deep bg-porcelain hover:bg-sand-soft'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <input
                    type="radio"
                    name="type"
                    value={option.value}
                    checked={type === option.value}
                    onChange={() => setType(option.value)}
                    className="size-4 accent-lagoon outline-none"
                  />
                  <span className="font-medium text-ink">{option.label}</span>
                </span>
                <span className="pl-[1.625rem] text-xs text-ink-soft">{option.hint}</span>
              </label>
            ))}
          </div>
        </fieldset>

        {error && (
          <Notice tone="error" title="Could not create the business">
            {error}
          </Notice>
        )}

        <Button type="submit" width="full" pending={pending} pendingLabel="Creating…">
          Create business
        </Button>
      </form>
    </AuthLayout>
  );
}
