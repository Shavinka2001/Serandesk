'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Card,
  EmptyState,
  Notice,
  Row,
  RowActions,
  RowText,
  Shell,
  SmallButton,
  Spinner,
  TextLink,
  Wordmark,
} from '../components/ui';
import { api, type BusinessStatus } from '@/lib/api';
import { useSession } from '@/lib/use-session';

type PlatformBusiness = {
  id: string;
  displayName: string;
  slug: string;
  type: 'VILLA' | 'RESTAURANT';
  status: BusinessStatus;
  createdAt: string;
  memberCount: number;
  invitationCount: number;
};

/**
 * Platform administration, for a Super Admin.
 *
 * Deliberately minimal, and deliberately free of customer data: business
 * names, types, statuses and counts. No guests, no bookings, no team member
 * names or addresses. Being a Super Admin does not open any workspace.
 */
export default function PlatformPage() {
  const router = useRouter();
  const { session } = useSession();

  const [businesses, setBusinesses] = useState<PlatformBusiness[] | null>(null);
  const [denied, setDenied] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const result = await api.platformBusinesses();

    if (result.ok) {
      setBusinesses(result.data.businesses);
      setDenied(null);
    } else {
      setDenied(result.error);
    }
  }, []);

  useEffect(() => {
    if (session.state === 'anonymous') {
      router.replace('/login');
      return;
    }
    if (session.state !== 'signed-in') return;

    let cancelled = false;

    void (async () => {
      const result = await api.platformBusinesses();
      if (cancelled) return;

      if (result.ok) {
        setBusinesses(result.data.businesses);
        setDenied(null);
      } else {
        setDenied(result.error);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [session.state, router]);

  async function toggle(business: PlatformBusiness) {
    const next: BusinessStatus = business.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    setBusy(business.id);
    await api.setBusinessStatus(business.id, next);
    await load();
    setBusy(null);
  }

  if (session.state === 'loading' || (!businesses && !denied)) {
    return (
      <Shell>
        <Wordmark subtitle="Platform" />
        <Card>
          <Spinner />
        </Card>
      </Shell>
    );
  }

  if (denied) {
    return (
      <Shell>
        <Wordmark subtitle="Platform" />
        <Card>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">
            Platform administration
          </h1>
          <div className="mt-5">
            <Notice title="Not available for this account">{denied}</Notice>
          </div>
          <div className="mt-6">
            <Link href="/" className="contents">
              <Button variant="secondary">Back to start</Button>
            </Link>
          </div>
        </Card>
      </Shell>
    );
  }

  return (
    <Shell>
      <Wordmark subtitle="Platform administration" />

      <Card>
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Businesses</h1>
        <p className="mt-1.5 text-sm text-ink-soft">
          Activate or suspend a business. Suspending blocks access for everyone in it, including
          people already signed in, and stops pending invitations from being accepted.
        </p>

        <div className="mt-6">
          {businesses && businesses.length === 0 ? (
            <EmptyState title="No businesses yet">
              Businesses appear here as soon as owners create them.
            </EmptyState>
          ) : (
            <div className="flex flex-col">
              {businesses?.map((business) => (
                <Row key={business.id}>
                  <RowText>
                    <p className="font-medium text-ink">{business.displayName}</p>
                    <p className="mt-0.5 text-sm text-ink-soft">
                      {business.type === 'VILLA' ? 'Villa' : 'Restaurant'} ·{' '}
                      {business.memberCount} {business.memberCount === 1 ? 'member' : 'members'}
                      {business.invitationCount > 0 && ` · ${business.invitationCount} invited`}
                    </p>
                  </RowText>
                  <RowActions>
                    <span
                      className={`inline-flex w-fit shrink-0 rounded-full px-2.5 py-1 text-xs font-medium tracking-wide whitespace-nowrap uppercase ${
                        business.status === 'ACTIVE'
                          ? 'bg-sand text-ink-soft'
                          : 'bg-apricot/50 text-ink'
                      }`}
                    >
                      {business.status === 'ACTIVE' ? 'Active' : 'Suspended'}
                    </span>
                    <SmallButton
                      tone={business.status === 'ACTIVE' ? 'danger' : 'neutral'}
                      disabled={busy !== null}
                      onClick={() => toggle(business)}
                    >
                      {business.status === 'ACTIVE' ? 'Suspend' : 'Activate'}
                    </SmallButton>
                  </RowActions>
                </Row>
              ))}
            </div>
          )}
        </div>
      </Card>

      <Card>
        <h2 className="text-lg font-semibold text-ink">Why this page shows so little</h2>
        <p className="mt-1.5 text-sm text-ink-soft">
          Platform administration is kept separate from customer data. This page lists businesses
          and counts only. To work inside a business, you have to be invited to it like anyone
          else.
        </p>
      </Card>

      <p className="text-center">
        <TextLink href="/">Back to start</TextLink>
      </p>
    </Shell>
  );
}
