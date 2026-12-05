'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  ActionMenu,
  Button,
  ButtonLink,
  Card,
  EmptyState,
  Field,
  InlineLink,
  LoadFailure,
  Notice,
  PageHeader,
  RoleBadge,
  SmallButton,
  Spinner,
  StatusDot,
  type MenuAction,
} from '../../../components/ui';
import { canManageTeam, hasRooms, roleLabel, useWorkspace } from '../../../components/workspace';
import { api, type InvitableRole, type PendingInvitation, type TeamMember } from '@/lib/api';
import {
  emailProblem,
  fieldOf,
  friendly,
  kindOf,
  type ApiFailure,
} from '@/lib/messages';

/**
 * Owner-only team management: active members and pending invitations, with
 * invite, resend, cancel and remove.
 *
 * Reception is not offered this screen in the navigation, and is refused it
 * by the API if they open the address by hand. The page shows what the API
 * allows rather than deciding for itself.
 *
 * The layout is built for a glance mid-shift: who is on the team, how to
 * reach them, what they can do, whether anything is waiting, and since when.
 * On a wide screen that is a six-column table across the full workspace
 * width; on a phone it is a list, with the address under the name.
 */

/**
 * Phones get two columns — the person, and the action menu pinned to the
 * right of the first row. From `lg` the same row becomes the six table
 * columns, so every row lines up with every other row even though each is
 * its own grid.
 *
 * Member and Email are the only flexible tracks, so the width the page gains
 * on a wide screen goes to the two things that actually run long: a person's
 * name and their address. Role, Status, Joined and the action button are
 * sized to their contents and stay put, which keeps a 1920px row from
 * spreading four short words across the canvas.
 */
const ROW = 'grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-2.5 px-5 py-3.5';
const COLUMNS =
  'lg:grid-cols-[minmax(5rem,1fr)_minmax(6rem,1.5fr)_minmax(6rem,max-content)_minmax(9.5rem,max-content)_minmax(5rem,max-content)_2.75rem] lg:items-center';

function expiryLabel(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

/**
 * The day a membership was written.
 *
 * This is a real column rather than a decorative one: the API returns the
 * membership row's own creation time, so it is the date the person joined
 * this workspace and not a guess made from their account. A value that does
 * not parse is shown as unknown rather than as "Invalid Date".
 */
function joinedLabel(iso: string): string | null {
  const date = new Date(iso);

  if (Number.isNaN(date.getTime())) return null;

  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; members: TeamMember[]; invitations: PendingInvitation[] }
  | { kind: 'failed'; message: string; denied: boolean };

/** What the invite panel is doing, and what it should offer next. */
type InviteState =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'reconciling' }
  /** The request did not come back and we could not confirm either way. */
  | { kind: 'unconfirmed'; email: string; message: string };

function TeamScreen() {
  const { businessId, business, me, role } = useWorkspace();
  // The API is the authority here; this only decides whether an action is
  // worth offering. A member who may not manage the team is never handed a
  // menu whose every item would come back refused.
  const mayManage = canManageTeam(role);
  const businessName = business.displayName;
  const params = useSearchParams();

  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [retrying, setRetrying] = useState(false);

  // Overview sends an owner here with the panel already open, so "Invite
  // member" is one action from there rather than two.
  const [inviteOpen, setInviteOpen] = useState(params.get('invite') === '1');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<InvitableRole>('RECEPTION');
  const [inviteError, setInviteError] = useState<string | undefined>(undefined);
  const [invite, setInvite] = useState<InviteState>({ kind: 'idle' });

  const [message, setMessage] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  /** The member whose removal is being confirmed, if any. */
  const [confirming, setConfirming] = useState<string | null>(null);

  const inviteInput = useRef<HTMLInputElement>(null);

  /**
   * Reads the team.
   *
   * An empty team and a team that could not be read are different answers,
   * and are kept apart all the way through: a failure never becomes an empty
   * list, and so never becomes a count of zero.
   */
  const load = useCallback(async (): Promise<LoadState> => {
    const result = await api.team(businessId);

    if (result.ok) {
      return {
        kind: 'ready',
        members: result.data.members,
        invitations: result.data.pendingInvitations,
      };
    }

    const failure = result as ApiFailure;

    return {
      kind: 'failed',
      message: friendly(failure, 'team'),
      denied: kindOf(failure) === 'denied',
    };
  }, [businessId]);

  useEffect(() => {
    // State is set after the await, and skipped once this screen has gone.
    let cancelled = false;

    void (async () => {
      const next = await load();
      if (!cancelled) setState(next);
    })();

    return () => {
      cancelled = true;
    };
  }, [load]);

  // Opening the panel moves the caret into the field, so the next thing the
  // owner does is type an address rather than hunt for it.
  useEffect(() => {
    if (inviteOpen) inviteInput.current?.focus();
  }, [inviteOpen]);

  const pendingAction = busy !== null || invite.kind !== 'idle';

  /** Runs one row action, then re-reads the list it changed. */
  async function run(
    key: string,
    action: () => Promise<{ ok: boolean }>,
    okText: string,
    context: 'resend' | 'cancel' | 'remove',
  ) {
    setBusy(key);
    setMessage(null);

    const result = await action();

    if (result.ok) {
      setMessage({ tone: 'ok', text: okText });
      const next = await load();
      // A read that fails after a write that worked must not wipe the list
      // out from under the person; the success still stands.
      if (next.kind === 'ready') setState(next);
    } else {
      setMessage({ tone: 'bad', text: friendly(result as ApiFailure, context) });
    }

    setBusy(null);
  }

  /**
   * Sends an invitation, and copes with not knowing whether it arrived.
   *
   * The dangerous case is a request that leaves the browser and never comes
   * back: the invitation may well have been written. Rather than offer
   * another send straight away, the list is re-read and the address looked
   * for. If it is there, the invitation was saved and the person is told so;
   * if it is not, a retry is safe to offer.
   *
   * A genuine retry is safe in any case — the API supersedes any outstanding
   * invitation for the same address, and a partial unique index holds it to
   * one — so this never leaves two live invitations behind.
   */
  async function sendInvite(raw: string) {
    const email = raw.trim();
    const problem = emailProblem(email, 'email address');

    if (problem) {
      setInviteError(problem);
      inviteInput.current?.focus();
      return;
    }

    setInviteError(undefined);
    setMessage(null);
    setInvite({ kind: 'sending' });

    const result = await api.invite(businessId, email, inviteRole);

    if (result.ok) {
      setInvite({ kind: 'idle' });
      setMessage({ tone: 'ok', text: `Invitation sent to ${email} as ${roleLabel(inviteRole)}.` });
      setInviteEmail('');
      setInviteOpen(false);

      const next = await load();
      if (next.kind === 'ready') setState(next);
      return;
    }

    const failure = result as ApiFailure;

    // A field rule belongs beside the field; the address stays as typed.
    const field = fieldOf(failure);
    if (field?.field === 'email') {
      setInvite({ kind: 'idle' });
      setInviteError(field.message);
      inviteInput.current?.focus();
      return;
    }

    if (failure.status !== 0) {
      setInvite({ kind: 'idle' });
      setMessage({ tone: 'bad', text: friendly(failure, 'invite') });
      return;
    }

    // The connection dropped. Find out what actually happened before
    // offering to send again.
    setInvite({ kind: 'reconciling' });

    const next = await load();

    if (next.kind !== 'ready') {
      setInvite({
        kind: 'unconfirmed',
        email,
        message:
          'The connection dropped and we could not check whether the invitation was saved. ' +
          'Check again before sending another.',
      });
      return;
    }

    setState(next);

    const saved = next.invitations.some(
      (invitation) => invitation.email.toLowerCase() === email.toLowerCase(),
    );

    if (saved) {
      // It did go through. Offering "try again" here would be asking somebody
      // to re-send a link that is already in the recipient's inbox.
      setInvite({ kind: 'idle' });
      setMessage({
        tone: 'ok',
        text: `Invitation to ${email} was saved before the connection dropped. It is on the list below.`,
      });
      setInviteEmail('');
      setInviteOpen(false);
      return;
    }

    setInvite({
      kind: 'unconfirmed',
      email,
      message: 'The connection dropped and the invitation was not saved. You can send it again.',
    });
  }

  const workspaceHref = `/app/${businessId}`;

  if (state.kind === 'loading') {
    return <Spinner label="Loading your team…" />;
  }

  if (state.kind === 'failed' && state.denied) {
    return (
      <>
        <PageHeader
          title="Team"
          hint="Only an owner can add or remove people."
        />
        <Notice tone="attention" title="This screen is not open to your role">
          {state.message}
        </Notice>
        <div>
          <ButtonLink href={workspaceHref} variant="secondary">
            Back to the overview
          </ButtonLink>
        </div>
      </>
    );
  }

  if (state.kind === 'failed') {
    // No heading count beside the title: nothing is known about the team, and
    // a figure here would be a number we made up.
    return (
      <>
        <PageHeader title="Team" />
        <LoadFailure
          title="Couldn’t load team"
          onRetry={() => {
            setRetrying(true);
            void load()
              .then(setState)
              .finally(() => setRetrying(false));
          }}
          retrying={retrying}
          retryLabel="Retry"
        >
          {state.message}
        </LoadFailure>
      </>
    );
  }

  const { members, invitations } = state;
  const ownerCount = members.filter((member) => member.role === 'OWNER').length;
  const total = members.length + invitations.length;

  const countLabel =
    `${members.length} ${members.length === 1 ? 'member' : 'members'}` +
    (invitations.length > 0 ? `, ${invitations.length} invited` : '');

  return (
    <>
      <PageHeader
        title="Team"
        meta={total === 0 ? undefined : countLabel}
        action={
          <Button
            onClick={() => setInviteOpen((open) => !open)}
            aria-expanded={inviteOpen}
            disabled={pendingAction}
          >
            Invite member
          </Button>
        }
      />

      {inviteOpen && (
        <Card>
          <form
            className="flex flex-col gap-5"
            onSubmit={(event) => {
              event.preventDefault();
              // Guarded as well as disabled: Enter in the field would
              // otherwise submit a second time while the first is in flight.
              if (invite.kind === 'sending' || invite.kind === 'reconciling') return;
              void sendInvite(inviteEmail);
            }}
            noValidate
          >
            {hasRooms(business.type) && (
              <RolePicker value={inviteRole} onChange={setInviteRole} />
            )}
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
            <div className="min-w-0 flex-1">
              <Field
                ref={inviteInput}
                label={hasRooms(business.type) ? 'Their email address' : 'Invite reception staff'}
                name="email"
                type="email"
                inputMode="email"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="name@yourproperty.lk"
                hint="They get a link that works once and expires after seven days."
                value={inviteEmail}
                error={inviteError}
                onChange={(event) => {
                  setInviteEmail(event.target.value);
                  if (invite.kind === 'unconfirmed') setInvite({ kind: 'idle' });
                }}
              />
            </div>
            <div className="flex shrink-0 gap-2 sm:mt-7">
              <Button
                type="submit"
                pending={invite.kind === 'sending' || invite.kind === 'reconciling'}
                pendingLabel={invite.kind === 'reconciling' ? 'Checking…' : 'Sending…'}
              >
                {invite.kind === 'unconfirmed' ? 'Send again' : 'Send invitation'}
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={invite.kind === 'sending' || invite.kind === 'reconciling'}
                onClick={() => {
                  setInviteOpen(false);
                  setInviteEmail('');
                  setInviteError(undefined);
                  setInvite({ kind: 'idle' });
                }}
              >
                Cancel
              </Button>
            </div>
            </div>
          </form>

          {invite.kind === 'unconfirmed' && (
            <div className="mt-4">
              <Notice tone="attention" title="We could not confirm that invitation">
                {invite.message}
              </Notice>
            </div>
          )}
        </Card>
      )}

      {/* Outcomes are announced, because the row that changed may be well
          below the fold on a phone. */}
      <div aria-live="polite" className="empty:hidden">
        {message && <Notice tone={message.tone === 'ok' ? 'calm' : 'error'}>{message.text}</Notice>}
      </div>

      {total === 0 ? (
        <EmptyState
          title="Nobody here yet"
          action={<SmallButton onClick={() => setInviteOpen(true)}>Invite member</SmallButton>}
        >
          Invite your reception staff and they will appear on this list.
        </EmptyState>
      ) : (
        <section className="rounded-2xl border border-sand-deep/70 bg-porcelain">
          <div
            className={`hidden items-center gap-x-4 rounded-t-2xl border-b border-sand-deep bg-sand-soft px-5 py-2.5 text-xs font-semibold tracking-[0.1em] text-ink-soft uppercase lg:grid ${COLUMNS}`}
          >
            <span>Member</span>
            <span>Email</span>
            <span>Role</span>
            <span>Status</span>
            <span>Joined</span>
            <span className="sr-only">Actions</span>
          </div>

          <ul className="divide-y divide-sand-deep [&>li:last-child]:rounded-b-2xl">
            {members.map((member) => {
              // The last owner cannot be removed; the API enforces it and no
              // action is offered, so nobody is handed one that fails.
              const isSoleOwner = member.role === 'OWNER' && ownerCount === 1;
              const isConfirming = confirming === member.userId;
              const joined = joinedLabel(member.joinedAt);

              const actions: MenuAction[] =
                isSoleOwner || !mayManage
                  ? []
                  : [
                      {
                        label:
                          member.userId === me.user.id ? 'Leave this business' : 'Remove access',
                        tone: 'danger',
                        onSelect: () => setConfirming(member.userId),
                      },
                    ];

              return (
                <li key={member.userId} className={`${ROW} ${COLUMNS}`}>
                  {/* On a phone the address sits under the name; from `lg` it
                      is a column of its own, so the same text is rendered in
                      one place or the other and never read out twice. */}
                  <div className="col-start-1 min-w-0 lg:col-start-1 lg:row-start-1">
                    <p className="font-medium text-ink break-anywhere">{member.name}</p>
                    <p className="mt-0.5 text-sm text-ink-soft break-anywhere lg:hidden">
                      {member.email}
                    </p>
                  </div>

                  <div className="hidden min-w-0 lg:col-start-2 lg:row-start-1 lg:block">
                    <p className="text-sm text-ink-soft break-anywhere">{member.email}</p>
                  </div>

                  {/* Role, status and the joining date share one wrapped line
                      on a phone and become their own columns once the table
                      appears. */}
                  <div className="col-start-1 flex flex-wrap items-center gap-x-3 gap-y-2 lg:contents">
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 lg:col-start-3 lg:row-start-1">
                      <RoleBadge role={member.role} />
                      {isSoleOwner && (
                        <span className="text-xs whitespace-nowrap text-ink-soft">Sole owner</span>
                      )}
                    </div>

                    <div className="min-w-0 lg:col-start-4 lg:row-start-1">
                      {member.emailVerified ? (
                        <StatusDot tone="ok">Active</StatusDot>
                      ) : (
                        <StatusDot tone="waiting">Email not confirmed</StatusDot>
                      )}
                    </div>

                    {joined && (
                      <p className="min-w-0 text-sm text-ink-soft lg:col-start-5 lg:row-start-1">
                        <span className="lg:hidden">Joined </span>
                        {joined}
                      </p>
                    )}
                  </div>

                  {/* The menu is rendered only when it would hold something. */}
                  <div className="col-start-2 row-start-1 flex min-w-0 items-start lg:col-start-6 lg:items-center lg:justify-end">
                    {!isConfirming && (
                      <ActionMenu label={member.name} actions={actions} disabled={pendingAction} />
                    )}
                  </div>

                  {/* The confirmation names the person, because "Remove
                      access" on its own is the same sentence for everybody on
                      the list. */}
                  {isConfirming && (
                    <div className="col-span-2 flex flex-col gap-3 rounded-xl border border-rust/25 bg-rust/5 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between lg:col-span-6">
                      <p className="text-sm leading-relaxed text-ink break-anywhere">
                        Remove <strong className="font-semibold">{member.name}</strong> (
                        {member.email}) from {businessName}? They lose access straight away.
                      </p>
                      <div className="flex shrink-0 gap-2">
                        <SmallButton
                          tone="danger"
                          pending={busy === `remove-${member.userId}`}
                          disabled={pendingAction}
                          onClick={async () => {
                            await run(
                              `remove-${member.userId}`,
                              () => api.removeMember(businessId, member.userId),
                              `${member.name} no longer has access to ${businessName}.`,
                              'remove',
                            );
                            setConfirming(null);
                          }}
                        >
                          Remove {member.name.split(' ')[0]}
                        </SmallButton>
                        <SmallButton disabled={pendingAction} onClick={() => setConfirming(null)}>
                          Keep
                        </SmallButton>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}

            {invitations.map((invitation) => (
              <li key={invitation.id} className={`${ROW} ${COLUMNS} bg-sand-soft/40`}>
                {/* Nobody has accepted yet, so there is no name to put under
                    Member. The address takes both flexible columns rather
                    than leaving one of them holding a dash. */}
                <div className="col-start-1 min-w-0 lg:col-start-1 lg:row-start-1 lg:col-span-2">
                  <p className="font-medium text-ink break-anywhere">{invitation.email}</p>
                  <p className="mt-0.5 text-sm text-ink-soft">Not joined yet</p>
                </div>

                <div className="col-start-1 flex flex-wrap items-center gap-x-3 gap-y-2 lg:contents">
                  <div className="min-w-0 lg:col-start-3 lg:row-start-1">
                    <RoleBadge role={invitation.role} />
                  </div>

                  <div className="min-w-0 lg:col-start-4 lg:row-start-1">
                    {invitation.expired ? (
                      <StatusDot tone="stale">Invitation expired</StatusDot>
                    ) : (
                      <StatusDot tone="waiting">
                        Invited · expires {expiryLabel(invitation.expiresAt)}
                      </StatusDot>
                    )}
                  </div>

                  {/* No joining date exists for somebody who has not joined.
                      The cell is held open on the table so the columns below
                      it stay aligned, and is simply absent on a phone. */}
                  <p className="hidden text-sm text-ink-soft lg:col-start-5 lg:row-start-1 lg:block">
                    <span aria-hidden="true">—</span>
                    <span className="sr-only">Not joined yet</span>
                  </p>
                </div>

                <div className="col-start-2 row-start-1 flex min-w-0 items-start lg:col-start-6 lg:items-center lg:justify-end">
                  <ActionMenu
                    label={invitation.email}
                    disabled={pendingAction}
                    actions={
                      mayManage
                        ? [
                            {
                              label: invitation.expired ? 'Send a new link' : 'Resend invitation',
                              onSelect: () =>
                                void run(
                                  `resend-${invitation.id}`,
                                  () => api.resendInvite(businessId, invitation.id),
                                  `A new link is on its way to ${invitation.email}. The old one no longer works.`,
                                  'resend',
                                ),
                            },
                            {
                              label: 'Cancel invitation',
                              tone: 'danger',
                              onSelect: () =>
                                void run(
                                  `cancel-${invitation.id}`,
                                  () => api.cancelInvite(businessId, invitation.id),
                                  `The invitation for ${invitation.email} has been cancelled.`,
                                  'cancel',
                                ),
                            },
                          ]
                        : []
                    }
                  />
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="text-sm leading-relaxed text-ink-soft">
        Reception works the desk without team management.
        {hasRooms(business.type) &&
          ' Housekeeping sees only the housekeeping board: no guest names, bookings or bills.'}{' '}
        <InlineLink href={workspaceHref}>Back to the overview</InlineLink>
      </p>
    </>
  );
}

const ROLE_CHOICES: { role: InvitableRole; title: string; detail: string }[] = [
  {
    role: 'RECEPTION',
    title: 'Reception',
    detail: 'Bookings, check-in and out, bills and messages.',
  },
  {
    role: 'HOUSEKEEPING',
    title: 'Housekeeping',
    detail: 'The housekeeping board only. No guest names, bookings or bills.',
  },
];

/** Who they will be: two cards rather than a select, because the difference needs saying. */
function RolePicker({
  value,
  onChange,
}: {
  value: InvitableRole;
  onChange: (role: InvitableRole) => void;
}) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-2 text-sm font-medium text-ink">Invite them as</legend>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {ROLE_CHOICES.map((choice) => (
          <label
            key={choice.role}
            className={`flex cursor-pointer items-start gap-3 rounded-xl border px-4 py-3 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-lagoon/40 ${
              value === choice.role
                ? 'border-lagoon bg-lagoon/5'
                : 'border-sand-deep bg-porcelain hover:bg-sand-soft'
            }`}
          >
            <input
              type="radio"
              name="invite-role"
              value={choice.role}
              checked={value === choice.role}
              onChange={() => onChange(choice.role)}
              className="mt-1 size-4 shrink-0 accent-lagoon"
            />
            <span className="min-w-0">
              <span className="block font-medium text-ink">{choice.title}</span>
              <span className="mt-0.5 block text-sm text-ink-soft">{choice.detail}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export default function TeamPage() {
  return (
    <Suspense fallback={<Spinner label="Loading your team…" />}>
      <TeamScreen />
    </Suspense>
  );
}
