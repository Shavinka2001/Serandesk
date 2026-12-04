'use client';

import { useState } from 'react';
import { Button, Field, Notice, TextLink } from '../components/ui';
import { AuthHeading, AuthLayout } from '../components/brand';
import { api } from '@/lib/api';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [pending, setPending] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setPending(true);
    await api.forgotPassword(email);
    // Always the same confirmation, whether or not the address has an account:
    // the screen must not reveal which addresses are registered.
    setSent(true);
    setPending(false);
  }

  return (
    <AuthLayout>
      {sent ? (
        <>
          <AuthHeading hint="The link works once and expires after an hour.">
            Check your inbox
          </AuthHeading>

          <Notice tone="calm">
            If an account exists for{' '}
            <strong className="font-semibold break-anywhere">{email}</strong>, a reset link is on
            its way.
          </Notice>

          {/* Only in development: a deployed SeranDesk delivers real email. */}
          {process.env.NODE_ENV !== 'production' && (
            <p className="mt-7 border-t border-sand-deep pt-5 text-xs leading-relaxed text-ink-soft">
              Running SeranDesk locally? No email is actually delivered in development. Open{' '}
              <code className="font-mono break-anywhere">http://localhost:4000/api/dev/mail</code>{' '}
              to read the link.
            </p>
          )}

          <div className="mt-2">
            <TextLink href="/login">Back to sign in</TextLink>
          </div>
        </>
      ) : (
        <>
          <AuthHeading hint="We will email you a link to choose a new one.">
            Reset your password
          </AuthHeading>

          <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
            <Field
              label="Email address"
              name="email"
              type="email"
              inputMode="email"
              autoComplete="username email"
              autoCapitalize="none"
              spellCheck={false}
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
            <Button type="submit" width="full" pending={pending} pendingLabel="Sending…">
              Send the link
            </Button>
          </form>

          <div className="mt-6 border-t border-sand-deep pt-5">
            <TextLink href="/login">Back to sign in</TextLink>
          </div>
        </>
      )}
    </AuthLayout>
  );
}
