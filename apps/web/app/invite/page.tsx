'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { Button, Notice, Spinner, TextLink } from '../components/ui';
import { AuthHeading, AuthLayout } from '../components/brand';
import { api, type MembershipRole } from '@/lib/api';
import { useSession } from '@/lib/use-session';

/**
 * The invited person's path into a business.
 *
 * Deliberately separate from owner onboarding: accepting an invitation goes
 * straight to the inviting business and never asks the person to create one.
 *
 * The screen leads with the business doing the inviting, because that is the
 * only thing the reader recognises — they have very likely never heard of
 * SeranDesk, and are checking that this link is the one their manager
 * mentioned.
 */

/** Why a link cannot be used, and the one thing worth doing about it. */
const REASONS: Record<string, { title: string; explain: string; next: string }> = {
  unknown: {
    title: 'This invitation link is not valid',
    explain:
      'The link may have been copied incompletely, or it may belong to a different invitation.',
    next: 'Ask whoever invited you to send a new one.',
  },
  expired: {
    title: 'This invitation has expired',
    explain: 'Invitations last seven days, and this one is past that.',
    next: 'Ask the owner to send a new one — it takes them a moment.',
  },
  already_used: {
    title: 'This invitation has already been used',
    explain: 'An account has already joined with this link, and each link works once.',
    next: 'If that account was yours, sign in instead.',
  },
  revoked: {
    title: 'This invitation was cancelled',
    explain: 'It was either cancelled, or replaced by a newer invitation sent to you.',
    next: 'Check your inbox for a more recent invitation, or ask for a new one.',
  },
  business_suspended: {
    title: 'This business is suspended',
    explain: 'Invitations cannot be accepted while a business is suspended.',
    next: 'The owner can tell you when it is active again.',
  },
};

const ROLE_LABEL: Record<MembershipRole, string> = {
  OWNER: 'Owner',
  RECEPTION: 'Reception',
  HOUSEKEEPING: 'Housekeeping',
};

function Invite() {
  const router = useRouter();
  const params = useSearchParams();
  const token = params.get('token');
  const { session, refresh } = useSession();

  const [preview, setPreview] = useState<
    | { kind: 'loading' }
    | { kind: 'valid'; email: string; businessName: string; role: MembershipRole }
    | { kind: 'invalid'; reason: string }
  >(token ? { kind: 'loading' } : { kind: 'invalid', reason: 'unknown' });

  const [error, setError] = useState<{ message: string; invitedEmail?: string } | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!token) {
      // Derived from the URL rather than set in the effect, so there is no
      // synchronous state update here.
      return;
    }

    let cancelled = false;

    void (async () => {
      const result = await api.previewInvitation(token);
      if (cancelled) return;

      if (!result.ok) {
        setPreview({ kind: 'invalid', reason: 'unknown' });
        return;
      }

      setPreview(
        result.data.valid
          ? {
              kind: 'valid',
              email: result.data.email,
              businessName: result.data.businessName,
              role: result.data.role,
            }
          : { kind: 'invalid', reason: result.data.reason },
      );
    })();

    return () => {
      cancelled = true;
    };
  }, [token]);

  async function accept() {
    if (!token) return;
    setPending(true);
    setError(null);

    const result = await api.acceptInvitation(token);

    if (result.ok) {
      await refresh();
      router.replace(`/app/${result.data.businessId}`);
      return;
    }

    setError({
      message: result.error,
      invitedEmail:
        typeof result.detail?.invitedEmail === 'string' ? result.detail.invitedEmail : undefined,
    });
    setPending(false);
  }

  async function switchAccount() {
    await api.signOut();
    const query = new URLSearchParams({ invite: token ?? '' });
    if (error?.invitedEmail) query.set('email', error.invitedEmail);
    router.replace(`/login?${query.toString()}`);
  }

  if (preview.kind === 'loading' || session.state === 'loading') {
    return (
      <AuthLayout>
        <Spinner label="Opening your invitation…" />
      </AuthLayout>
    );
  }

  if (preview.kind === 'invalid') {
    const reason = REASONS[preview.reason] ?? REASONS.unknown;

    return (
      <AuthLayout>
        <AuthHeading hint={reason.explain}>{reason.title}</AuthHeading>

        <Notice tone="calm">{reason.next}</Notice>

        {/* Signing in is the useful next step for anyone who already has an
            account; the rest can only start over. */}
        <div className="mt-7 flex flex-col gap-3">
          <Link href="/login" className="contents">
            <Button width="full">Sign in</Button>
          </Link>
          <div className="text-center">
            <TextLink href="/">Back to start</TextLink>
          </div>
        </div>
      </AuthLayout>
    );
  }

  const role = ROLE_LABEL[preview.role];
  const signedInElsewhere =
    session.state === 'signed-in' &&
    session.me.user.email.toLowerCase() !== preview.email.toLowerCase();

  return (
    <AuthLayout>
      <p className="text-sm font-medium tracking-[0.14em] text-lagoon uppercase">You are invited</p>

      <AuthHeading hint={<>You have been invited as <strong className="font-semibold text-ink">{role}</strong>.</>}>
        Join {preview.businessName}
      </AuthHeading>

      <dl className="mb-7 flex flex-col gap-3 rounded-xl border border-sand-deep bg-sand-soft px-4 py-3.5 text-sm">
        <div className="flex flex-col gap-0.5">
          <dt className="text-ink-soft">Invitation sent to</dt>
          <dd className="font-medium text-ink break-anywhere">{preview.email}</dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-ink-soft">Your role</dt>
          <dd className="font-medium text-ink">{role}</dd>
        </div>
      </dl>

      {session.state === 'anonymous' && (
        <div className="flex flex-col gap-3">
          <p className="text-sm leading-relaxed text-ink-soft">
            Create an account with that address to accept, or sign in if you already have one.
          </p>
          <Link
            href={`/register?invite=${encodeURIComponent(token ?? '')}&email=${encodeURIComponent(preview.email)}`}
            className="contents"
          >
            <Button width="full">Create an account</Button>
          </Link>
          <Link
            href={`/login?invite=${encodeURIComponent(token ?? '')}&email=${encodeURIComponent(preview.email)}`}
            className="contents"
          >
            <Button variant="secondary" width="full">
              Sign in
            </Button>
          </Link>
        </div>
      )}

      {session.state === 'signed-in' && (
        <div className="flex flex-col gap-4">
          {!session.me.user.emailVerified && (
            <Notice title="Confirm your email address first">
              You need to confirm {session.me.user.email} before you can accept this invitation.{' '}
              <Link
                href={`/verify-email?invite=${encodeURIComponent(token ?? '')}`}
                className="font-medium text-lagoon underline-offset-4 hover:underline focus-ring"
              >
                Confirm it now
              </Link>
            </Notice>
          )}

          {signedInElsewhere && (
            <Notice tone="attention" title="You are signed in as someone else">
              This invitation is for {preview.email}, and you are signed in as{' '}
              {session.me.user.email}.
            </Notice>
          )}

          {error && (
            <Notice tone="error" title="Could not accept the invitation">
              {error.message}
            </Notice>
          )}

          <Button
            onClick={accept}
            width="full"
            pending={pending}
            pendingLabel="Joining…"
            disabled={!session.me.user.emailVerified}
          >
            Accept and join {preview.businessName}
          </Button>

          {(signedInElsewhere || error?.invitedEmail) && (
            <Button variant="secondary" width="full" onClick={switchAccount}>
              {error?.invitedEmail
                ? `Sign in as ${error.invitedEmail}`
                : `Sign in as ${preview.email}`}
            </Button>
          )}

          <p className="text-center text-sm text-ink-soft break-anywhere">
            Signed in as {session.me.user.email}
          </p>
        </div>
      )}
    </AuthLayout>
  );
}

export default function InvitePage() {
  return (
    <Suspense fallback={<Spinner />}>
      <Invite />
    </Suspense>
  );
}
