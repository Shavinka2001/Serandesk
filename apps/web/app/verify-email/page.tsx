'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { Button, Notice, Spinner, TextLink } from '../components/ui';
import { AuthHeading, AuthLayout } from '../components/brand';
import { api } from '@/lib/api';
import { landingPathFor, useSession } from '@/lib/use-session';

/**
 * Two jobs in one place:
 *   with ?token=...  complete verification
 *   without a token  explain that verification is pending, and offer a resend
 *
 * The token arrives in the URL but is submitted by POST, so a mail scanner or
 * a link preview following the link cannot burn it.
 */
function VerifyEmail() {
  const router = useRouter();
  const params = useSearchParams();
  const token = params.get('token');
  const inviteToken = params.get('invite');
  const { session, refresh } = useSession();

  const [outcome, setOutcome] = useState<'idle' | 'working' | 'done' | 'failed'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [resent, setResent] = useState(false);
  const [resending, setResending] = useState(false);
  const attempted = useRef(false);

  useEffect(() => {
    if (!token || attempted.current) return;
    attempted.current = true;

    void (async () => {
      setOutcome('working');
      const result = await api.verifyEmail(token);

      if (result.ok) {
        setOutcome('done');
        await refresh();
      } else {
        setOutcome('failed');
        setError(result.error);
      }
    })();
  }, [token, refresh]);

  function continueOn() {
    if (inviteToken) {
      router.replace(`/invite?token=${encodeURIComponent(inviteToken)}`);
    } else if (session.state === 'signed-in') {
      router.replace(landingPathFor(session.me));
    } else {
      router.replace('/login');
    }
  }

  async function resend() {
    setResending(true);
    await api.resendVerification();
    setResent(true);
    setResending(false);
  }


  if (token) {
    return (
      <AuthLayout>
        {outcome === 'working' && <Spinner label="Confirming your email address…" />}

        {outcome === 'done' && (
          <>
            <AuthHeading hint="Your email address is confirmed. Thank you.">
              You are all set
            </AuthHeading>
            <Button width="full" onClick={continueOn}>
              Continue
            </Button>
          </>
        )}

        {outcome === 'failed' && (
          <>
            <AuthHeading hint="Confirmation links can only be used once, and they expire after 24 hours.">
              That link did not work
            </AuthHeading>

            <Notice tone="error" title="The link is no longer valid">
              {error}
            </Notice>

            <div className="mt-7">
              {session.state === 'signed-in' ? (
                <Button
                  width="full"
                  pending={resending}
                  pendingLabel="Sending…"
                  onClick={resend}
                >
                  Send me a new link
                </Button>
              ) : (
                <Link href="/login" className="contents">
                  <Button width="full">Sign in to get a new link</Button>
                </Link>
              )}
            </div>

            <div aria-live="polite">
              {resent && (
                <p className="mt-4 text-sm text-ink-soft">
                  A new link is on its way. Check your inbox.
                </p>
              )}
            </div>
          </>
        )}
      </AuthLayout>
    );
  }

  const confirmed = session.state === 'signed-in' && session.me.user.emailVerified;

  return (
    <AuthLayout>
      {confirmed ? (
        <>
          <AuthHeading hint="Nothing more to do here.">Your address is confirmed</AuthHeading>
          <Button width="full" onClick={continueOn}>
            Continue
          </Button>
        </>
      ) : (
        <>
          <AuthHeading
            hint={
              session.state === 'signed-in' ? (
                <>
                  We sent a confirmation link to{' '}
                  <strong className="font-semibold text-ink break-anywhere">
                    {session.me.user.email}
                  </strong>
                  . Open it to finish setting up your account.
                </>
              ) : (
                'We sent you a confirmation link. Open it to finish setting up your account.'
              )
            }
          >
            Check your inbox
          </AuthHeading>

          <div className="flex flex-col gap-3">
            {session.state === 'signed-in' && (
              <Button width="full" pending={resending} pendingLabel="Sending…" onClick={resend}>
                Resend the link
              </Button>
            )}
            <Button variant="secondary" width="full" onClick={() => void refresh()}>
              I have confirmed it
            </Button>
          </div>

          <div aria-live="polite">
            {resent && (
              <p className="mt-4 text-sm text-ink-soft">Sent. It can take a moment to arrive.</p>
            )}
          </div>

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
      )}
    </AuthLayout>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <VerifyEmail />
    </Suspense>
  );
}
