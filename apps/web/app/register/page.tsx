'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useRef, useState } from 'react';
import { Button, Field, InlineLink, Notice, PasswordField, Spinner } from '../components/ui';
import { AuthHeading, AuthLayout } from '../components/brand';
import { api } from '@/lib/api';
import {
  MIN_PASSWORD,
  emailProblem,
  fieldOf,
  friendly,
  newPasswordProblem,
  requiredProblem,
  type ApiFailure,
} from '@/lib/messages';

type Errors = { name?: string; email?: string; password?: string };

function RegisterForm() {
  const router = useRouter();
  const params = useSearchParams();

  // An invitation link sends people here with the invited address prefilled,
  // and returns them to the invitation once they have an account.
  const invitedEmail = params.get('email') ?? '';
  const inviteToken = params.get('invite');
  const invited = Boolean(inviteToken || invitedEmail);

  const [email, setEmail] = useState(invitedEmail);
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const nameInput = useRef<HTMLInputElement>(null);
  const emailInput = useRef<HTMLInputElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);

  const loginHref = inviteToken
    ? `/login?invite=${encodeURIComponent(inviteToken)}&email=${encodeURIComponent(email)}`
    : '/login';

  function focusFirst(next: Errors) {
    if (next.name) nameInput.current?.focus();
    else if (next.email) emailInput.current?.focus();
    else if (next.password) passwordInput.current?.focus();
  }

  function placeFailure(result: ApiFailure) {
    const field = fieldOf(result);

    if (field && (field.field === 'name' || field.field === 'email' || field.field === 'password')) {
      const next = { [field.field]: field.message } as Errors;
      setErrors(next);
      focusFirst(next);
      return;
    }

    // An address already in use is a sentence the API writes for a person, so
    // it is shown; anything unrecognised is replaced before it reaches here.
    setFailure(friendly(result, 'register'));
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (pending) return;

    const next: Errors = {
      name: requiredProblem(name, 'your name'),
      email: emailProblem(email),
      password: newPasswordProblem(password),
    };

    if (next.name || next.email || next.password) {
      // Name, address and password all stay put: a rejected password should
      // not cost somebody the two fields they got right.
      setErrors(next);
      setFailure(null);
      focusFirst(next);
      return;
    }

    setErrors({});
    setFailure(null);
    setPending(true);

    const registered = await api.register({ email: email.trim(), name: name.trim(), password });

    if (!registered.ok) {
      placeFailure(registered);
      setPending(false);
      return;
    }

    // Sign in immediately so the person has somewhere to stand while they go
    // and confirm their address.
    await api.signIn({ email: email.trim(), password });

    const next1 = inviteToken
      ? `/verify-email?invite=${encodeURIComponent(inviteToken)}`
      : '/verify-email';
    router.replace(next1);
  }

  return (
    <AuthLayout>
      <AuthHeading
        hint={
          invited
            ? 'Confirm your email address next, and your invitation is accepted straight after.'
            : 'Confirm your email address next, then name your villa or restaurant.'
        }
      >
        Create your account
      </AuthHeading>

      {invited && (
        <div className="mb-6">
          <Notice tone="calm" title="You were invited to a team">
            {invitedEmail ? (
              <>
                Use <strong className="font-semibold break-anywhere">{invitedEmail}</strong> so your
                invitation can be accepted. You will not be asked to create a business — you are
                joining one.
              </>
            ) : (
              <>
                Use the address your invitation was sent to. You will not be asked to create a
                business — you are joining one.
              </>
            )}
          </Notice>
        </div>
      )}

      <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
        <Field
          ref={nameInput}
          label="Your name"
          name="name"
          autoComplete="name"
          value={name}
          error={errors.name}
          onChange={(event) => setName(event.target.value)}
        />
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
          autoComplete="new-password"
          hint={`At least ${MIN_PASSWORD} characters. A short phrase works well.`}
          value={password}
          error={errors.password}
          onChange={(event) => setPassword(event.target.value)}
        />

        {failure && (
          <Notice tone="error" title="Could not create the account">
            {failure}
          </Notice>
        )}

        <Button type="submit" width="full" pending={pending} pendingLabel="Creating account…">
          Create account
        </Button>
      </form>

      <p className="mt-7 border-t border-sand-deep pt-5 text-sm text-ink-soft">
        Already have an account? <InlineLink href={loginHref}>Sign in</InlineLink>
      </p>
    </AuthLayout>
  );
}

export default function RegisterPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <RegisterForm />
    </Suspense>
  );
}
