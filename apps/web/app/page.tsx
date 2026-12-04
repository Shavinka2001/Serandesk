'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { PublicHeader } from './components/brand';
import { ButtonLink, InlineLink, Notice, Spinner } from './components/ui';
import { landingPathFor, useSession } from '@/lib/use-session';

/**
 * The public entrance.
 *
 * Signed-in people are sent straight to where they belong, so nobody has to
 * navigate to their own workspace by hand. Everyone else gets one editorial
 * column: what this is, the one action worth taking, and an honest list of
 * what the product does today.
 *
 * There is no hospitality photograph here. The project owns no image asset
 * and nothing licensed was supplied, and a stock photograph of somebody
 * else's villa would be a claim about a property SeranDesk does not run — so
 * the warmth is carried by type, the ivory canvas and the lagoon rule
 * instead.
 */
export default function HomePage() {
  const router = useRouter();
  const { session } = useSession();

  useEffect(() => {
    if (session.state === 'signed-in') {
      router.replace(landingPathFor(session.me));
    }
  }, [session, router]);

  return (
    <div className="flex min-h-full flex-col">
      <PublicHeader
        action={
          session.state === 'anonymous' ? (
            <Link
              href="/login"
              className="inline-flex min-h-11 items-center rounded-xl px-3 text-[0.9375rem] font-medium text-ink no-underline transition-colors hover:bg-sand-soft focus-ring"
            >
              Sign in
            </Link>
          ) : undefined
        }
      />

      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-5 py-12 sm:px-8 sm:py-16 lg:py-24">
        {session.state === 'loading' && <Spinner />}

        {session.state === 'signed-in' && <Spinner label="Taking you to your workspace…" />}

        {session.state === 'unreachable' && (
          <div className="max-w-xl">
            <Notice tone="error" title="SeranDesk is not responding">
              The service could not be reached from this browser. If you are running SeranDesk
              locally, start it with <code className="font-mono">npm run dev</code> and reload this
              page.
            </Notice>
          </div>
        )}

        {session.state === 'anonymous' && (
          <div className="grid gap-x-16 gap-y-14 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
            {/* The introduction, and the one action. */}
            <section>
              <p className="text-[0.75rem] font-semibold tracking-[0.18em] text-lagoon uppercase">
                Villa and restaurant operations
              </p>

              <h1 className="font-display mt-5 max-w-[16ch] text-[2.5rem] leading-[1.08] text-balance text-ink sm:text-[3.25rem] lg:text-[3.75rem]">
                The staff desk for your property
              </h1>

              <p className="mt-6 max-w-[48ch] text-lg leading-relaxed text-ink-soft">
                One place for the people on shift. Set up your villa or restaurant, invite the team
                by email, and give everyone exactly the access their role needs.
              </p>

              <div className="mt-9">
                <ButtonLink href="/register">Create account</ButtonLink>
              </div>

              <p className="mt-6 text-sm leading-relaxed text-ink-soft">
                Invited by a property? Open the link in your invitation email —{' '}
                <InlineLink href="/login">or sign in</InlineLink> if you already have an account.
              </p>
            </section>

            {/* What is actually built. Nothing on this list is a promise. */}
            <section className="border-t border-sand-deep pt-8 lg:border-t-0 lg:border-l lg:pt-1 lg:pl-10">
              <h2 className="text-[0.75rem] font-semibold tracking-[0.14em] text-ink-soft uppercase">
                What you can do today
              </h2>

              <dl className="mt-6 flex flex-col">
                <Feature title="Set up your business">
                  Create a villa or a restaurant workspace in a couple of fields, with its own name
                  and its own people.
                </Feature>
                <Feature title="Invite your team by email">
                  Each invitation is a link that works once and expires after seven days. Resend or
                  cancel one at any time.
                </Feature>
                <Feature title="Owner and Reception roles">
                  Owners manage the team. Reception gets the workspace without it. A business can
                  never be left without an owner.
                </Feature>
                <Feature title="Accounts people can recover">
                  Confirmed email addresses, and a password reset that does not go through you.
                </Feature>
              </dl>

              <p className="mt-8 border-t border-sand-deep pt-5 text-sm leading-relaxed text-ink-soft">
                Rooms, bookings and billing are being built. Each one appears the day it works.
              </p>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}

/** One thing the product does, with the plain sentence that proves it. */
function Feature({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="border-t border-sand-deep/70 py-4 first:border-t-0 first:pt-0">
      <dt className="text-[0.9375rem] font-semibold text-ink">{title}</dt>
      <dd className="mt-1 text-sm leading-relaxed text-ink-soft">{children}</dd>
    </div>
  );
}
