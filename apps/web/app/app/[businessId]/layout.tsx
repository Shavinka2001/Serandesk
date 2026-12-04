'use client';

import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Button, ButtonLink, Card, Notice, Shell, Spinner, Wordmark } from '../../components/ui';
import {
  useSignOut,
  WorkspaceChrome,
  type Workspace,
  type WorkspaceBusiness,
} from '../../components/workspace';
import { api } from '@/lib/api';
import { useSession } from '@/lib/use-session';

/**
 * Every signed-in workspace screen hangs off this layout.
 *
 * It asks the API which business this is and what the caller may do in it,
 * once, and hands the answer to the chrome and to the page below. The business
 * id in the URL is an argument and not a credential: the membership behind it
 * is resolved by the API on this request, so a removed member or a suspended
 * business is refused here, not merely hidden.
 */
export default function WorkspaceLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const params = useParams<{ businessId: string }>();
  const businessId = params.businessId;
  const { session } = useSession();
  const signOut = useSignOut();

  const [state, setState] = useState<
    | { kind: 'loading' }
    | { kind: 'ready'; workspace: Workspace }
    | { kind: 'denied'; message: string }
  >({ kind: 'loading' });

  /** A saved name or logo, shown everywhere at once without reading again. */
  const setBusiness = useCallback((business: WorkspaceBusiness) => {
    setState((current) =>
      current.kind === 'ready'
        ? { kind: 'ready', workspace: { ...current.workspace, business } }
        : current,
    );
  }, []);

  useEffect(() => {
    if (session.state === 'anonymous') {
      router.replace('/login');
      return;
    }
    if (session.state !== 'signed-in') return;

    const me = session.me;

    // The state update happens after the await, and is skipped once this
    // screen has gone away.
    let cancelled = false;

    void (async () => {
      const result = await api.business(businessId);
      if (cancelled) return;

      if (result.ok) {
        setState({
          kind: 'ready',
          workspace: {
            businessId,
            business: result.data.business,
            role: result.data.role,
            me,
            setBusiness,
          },
        });
      } else {
        setState({ kind: 'denied', message: result.error });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [businessId, session, router, setBusiness]);

  // An API that cannot be reached and a business that refuses us are the same
  // thing to the person in front of the screen: no workspace to open.
  const refusal =
    session.state === 'unreachable'
      ? session.error
      : state.kind === 'denied'
        ? state.message
        : null;

  // No navigation around an access refusal: there is nothing in this business
  // to navigate to.
  if (refusal !== null) {
    return (
      <Shell size="form">
        <Wordmark subtitle="Villa and restaurant operations" />
        <Card>
          <Notice tone="attention" title="You do not have access here">
            {refusal}
          </Notice>
          <p className="mt-5 text-sm leading-relaxed text-ink-soft">
            If your access was removed, or the business has been suspended, your owner or SeranDesk
            support can tell you more.
          </p>
          <div className="mt-6 flex flex-col gap-3 sm:flex-row">
            <ButtonLink href="/" variant="secondary">
              Back to start
            </ButtonLink>
            <Button variant="secondary" onClick={signOut}>
              Sign out
            </Button>
          </div>
        </Card>
      </Shell>
    );
  }

  if (state.kind !== 'ready') {
    return (
      <Shell>
        <Spinner label="Opening your workspace…" />
      </Shell>
    );
  }

  return <WorkspaceChrome workspace={state.workspace}>{children}</WorkspaceChrome>;
}
