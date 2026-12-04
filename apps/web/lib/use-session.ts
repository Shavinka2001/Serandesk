'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, type Me } from './api';

type SessionState =
  | { state: 'loading' }
  | { state: 'anonymous' }
  | { state: 'signed-in'; me: Me }
  | { state: 'unreachable'; error: string };

function toState(result: Awaited<ReturnType<typeof api.me>>): SessionState {
  if (result.ok) return { state: 'signed-in', me: result.data };
  if (result.status === 0) return { state: 'unreachable', error: result.error };
  return { state: 'anonymous' };
}

/**
 * Reads the signed-in account from the API.
 *
 * The session is an HttpOnly cookie, so the only way to know who is signed in
 * is to ask the server. Nothing here is treated as authorization: the screens
 * use it to decide what to show, and the API decides what is allowed.
 */
export function useSession() {
  const [session, setSession] = useState<SessionState>({ state: 'loading' });

  /** For use from event handlers, after something has changed the session. */
  const refresh = useCallback(async () => {
    setSession(toState(await api.me()));
  }, []);

  useEffect(() => {
    // The state update happens after the await, and is skipped once the
    // component has gone away, so a slow response cannot update a dead screen.
    let cancelled = false;

    void (async () => {
      const result = await api.me();
      if (!cancelled) setSession(toState(result));
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  return { session, refresh };
}

/** Where a signed-in account should land. */
export function landingPathFor(me: Me): string {
  if (!me.user.emailVerified) return '/verify-email';

  const owned = me.memberships.find((membership) => membership.role === 'OWNER');
  const any = owned ?? me.memberships[0];

  if (any) return `/app/${any.businessId}`;
  if (me.user.isSuperAdmin) return '/platform';

  return '/onboarding';
}
