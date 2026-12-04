'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { Button, Field, Notice, Spinner, TextLink } from '../components/ui';
import { AuthHeading, AuthLayout } from '../components/brand';
import { api } from '@/lib/api';

function ResetPassword() {
  const params = useSearchParams();
  const token = params.get('token');

  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!token) return;

    setPending(true);
    setError(null);

    const result = await api.resetPassword(token, password);

    if (result.ok) {
      setDone(true);
    } else {
      // The typed password stays, so a rejected one can be lengthened rather
      // than thought up again.
      setError(result.error);
    }
    setPending(false);
  }


  if (!token) {
    return (
      <AuthLayout>
        <AuthHeading hint="Open the link from your reset email, or ask for a new one.">
          This page needs a reset link
        </AuthHeading>

        <Link href="/forgot-password" className="contents">
          <Button width="full">Request a reset link</Button>
        </Link>

        <div className="mt-6 border-t border-sand-deep pt-5">
          <TextLink href="/login">Back to sign in</TextLink>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout>
      {done ? (
        <>
          <AuthHeading hint="You have been signed out everywhere else, for safety.">
            Password changed
          </AuthHeading>
          <Link href="/login" className="contents">
            <Button width="full">Sign in</Button>
          </Link>
        </>
      ) : (
        <>
          <AuthHeading hint="Choose a new password for your account.">
            Set a new password
          </AuthHeading>

          {/* The hidden username field is what lets a password manager file
              the new password against the right account. */}
          <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
            <input type="hidden" name="username" autoComplete="username" />
            <Field
              label="New password"
              name="password"
              type="password"
              autoComplete="new-password"
              required
              hint="At least 12 characters. A short phrase works well."
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />

            {error && (
              <Notice tone="error" title="Could not change the password">
                {error} Reset links work once and expire after an hour.
              </Notice>
            )}

            <Button type="submit" width="full" pending={pending} pendingLabel="Saving…">
              Change password
            </Button>
          </form>

          <div className="mt-6 border-t border-sand-deep pt-5">
            <TextLink href="/forgot-password">Ask for a new reset link</TextLink>
          </div>
        </>
      )}
    </AuthLayout>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <ResetPassword />
    </Suspense>
  );
}
