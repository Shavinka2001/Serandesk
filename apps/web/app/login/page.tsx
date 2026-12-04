'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useRef, useState } from 'react';
import { Button, Field, InlineLink, Notice, PasswordField, Spinner } from '../components/ui';
import { AuthHeading, AuthLayout } from '../components/brand';
import { api } from '@/lib/api';
import { landingPathFor } from '@/lib/use-session';
import {
  emailProblem,
  fieldOf,
  isTemporary,
  passwordProblem,
  signInMessage,
  type ApiFailure,
} from '@/lib/messages';

type Errors = { email?: string; password?: string };

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();

  // An invitation rides through sign-in in the query string, so somebody who
  // arrives from an invitation email lands back on it rather than on their
  // own workspace.
  const inviteToken = params.get('invite');
  const prefill = params.get('email') ?? '';

  const [email, setEmail] = useState(prefill);
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState<{ message: string; retryable: boolean } | null>(null);
  const [pending, setPending] = useState(false);

  const emailInput = useRef<HTMLInputElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);

  const registerHref = inviteToken
    ? `/register?invite=${encodeURIComponent(inviteToken)}&email=${encodeURIComponent(email)}`
    : '/register';

  /** Puts the keyboard on the first field that is wrong, in reading order. */
  function focusFirst(next: Errors) {
    if (next.email) emailInput.current?.focus();
    else if (next.password) passwordInput.current?.focus();
  }

  /** Reports a rule the API rejected beside the field it belongs to. */
  function placeFailure(result: ApiFailure) {
    const field = fieldOf(result);

    if (field && (field.field === 'email' || field.field === 'password')) {
      const next = { [field.field]: field.message } as Errors;
      setErrors(next);
      focusFirst(next);
      return;
    }

    setFailure({ message: signInMessage(result), retryable: isTemporary(result) });
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (pending) return;

    const next: Errors = {
      email: emailProblem(email),
      password: passwordProblem(password),
    };

    if (next.email || next.password) {
      // Nothing typed is thrown away: the address stays exactly as entered.
      setErrors(next);
      setFailure(null);
      focusFirst(next);
      return;
    }

    setErrors({});
    setFailure(null);
    setPending(true);

    const result = await api.signIn({ email: email.trim(), password });

    if (!result.ok) {
      // The typed address stays in state, so a wrong password costs one field
      // rather than the whole form.
      placeFailure(result);
      setPending(false);
      return;
    }

    router.replace(
      inviteToken ? `/invite?token=${encodeURIComponent(inviteToken)}` : landingPathFor(result.data),
    );
  }

  return (
    <AuthLayout>
      <AuthHeading hint="Sign in to your property’s workspace.">Sign in</AuthHeading>

      {inviteToken && (
        <div className="mb-6">
          <Notice tone="calm">
            Sign in with the address your invitation was sent to, and we will take you straight back
            to it.
          </Notice>
        </div>
      )}

      {/* One form element, so a password manager sees a complete login. */}
      <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
        <Field
          ref={emailInput}
          label="Email address"
          name="email"
          type="email"
          inputMode="email"
          autoComplete="username email"
          autoCapitalize="none"
          spellCheck={false}
          value={email}
          error={errors.email}
          onChange={(event) => setEmail(event.target.value)}
        />
        <PasswordField
          ref={passwordInput}
          label="Password"
          name="password"
          autoComplete="current-password"
          value={password}
          error={errors.password}
          onChange={(event) => setPassword(event.target.value)}
          labelAction={
            // A real tap target: the negative margin keeps the label row the
            // height it looks, while the hit area is a full 44px.
            <Link
              href="/forgot-password"
              className="-my-3 inline-flex min-h-11 items-center py-3 text-sm font-medium text-lagoon underline-offset-4 hover:underline focus-ring"
            >
              Forgot password?
            </Link>
          }
        />

        {failure && (
          <Notice tone="error" title="Could not sign in">
            {failure.message}
          </Notice>
        )}

        <Button type="submit" width="full" pending={pending} pendingLabel="Signing in…">
          Sign in
        </Button>
      </form>

      <p className="mt-7 border-t border-sand-deep pt-5 text-sm text-ink-soft">
        New to SeranDesk? <InlineLink href={registerHref}>Create an account</InlineLink>
      </p>
    </AuthLayout>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <LoginForm />
    </Suspense>
  );
}
