'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { Sheet } from './sheet';

/**
 * SeranDesk as an installed app: the service worker, the "Install app"
 * button, and the bar that says the phone has lost its connection.
 */

/* ------------------------------------------------------------------ *
 * Service worker
 * ------------------------------------------------------------------ */

/**
 * Registers `/sw.js`, which only shows the offline screen when a page cannot
 * load (see the file itself). A browser without service workers, or one
 * that refuses (a private window, a plain-HTTP address that is not
 * localhost), simply runs without it: nothing else depends on it.
 */
export function ServiceWorker() {
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const register = () => {
      navigator.serviceWorker
        .register('/sw.js', { scope: '/', updateViaCache: 'none' })
        .catch(() => {
          // Not fatal: the app works the same without the offline screen.
        });
    };
    if (document.readyState === 'complete') register();
    else window.addEventListener('load', register, { once: true });
    return () => window.removeEventListener('load', register);
  }, []);
  return null;
}

/* ------------------------------------------------------------------ *
 * Connection
 * ------------------------------------------------------------------ */

function subscribeOnline(callback: () => void) {
  window.addEventListener('online', callback);
  window.addEventListener('offline', callback);
  return () => {
    window.removeEventListener('online', callback);
    window.removeEventListener('offline', callback);
  };
}

/** True while the browser knows it has no connection. */
export function useOffline(): boolean {
  return useSyncExternalStore(
    subscribeOnline,
    () => !navigator.onLine,
    () => false,
  );
}

/**
 * A thin bar across the top of the workspace while the phone is offline, so
 * a save that fails is not a surprise. It goes by itself when the connection
 * returns.
 */
export function OfflineBar() {
  const offline = useOffline();
  if (!offline) return null;
  return (
    <div
      role="status"
      className="sticky top-0 z-40 flex items-center justify-center gap-2 bg-ink px-4 py-2 text-center text-sm font-medium text-sand"
    >
      <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-apricot" />
      You’re offline. Nothing can be saved until the connection is back.
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Install
 * ------------------------------------------------------------------ */

/** Chrome's install event, which is not in the DOM types. */
type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

type InstallState =
  | { kind: 'hidden' }
  /** Android and desktop Chrome or Edge: the browser's own install dialog. */
  | { kind: 'prompt'; event: InstallPromptEvent }
  /** iPhone and iPad: no install dialog exists, so the steps are shown. */
  | { kind: 'ios' };

function isStandalone(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

function isIos(): boolean {
  const ua = navigator.userAgent;
  // iPadOS reports itself as a Mac, but a Mac has no touch screen.
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

function useInstall(): [InstallState, () => void] {
  const [state, setState] = useState<InstallState>({ kind: 'hidden' });

  useEffect(() => {
    if (isStandalone()) return;

    const onPrompt = (event: Event) => {
      // Keep the browser's mini-bar away; the button offers it instead.
      event.preventDefault();
      setState({ kind: 'prompt', event: event as InstallPromptEvent });
    };
    const onInstalled = () => setState({ kind: 'hidden' });

    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    // Deferred so the first render matches the server's, which knows no device.
    const timer = window.setTimeout(() => {
      if (isIos()) setState((current) => (current.kind === 'hidden' ? { kind: 'ios' } : current));
    }, 0);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  return [state, () => setState({ kind: 'hidden' })];
}

/**
 * "Install app", at the foot of the sidebar. Shown only where installing is
 * possible and not yet done; on an iPhone it opens the two steps, because
 * Safari has no install dialog to open.
 */
export function InstallApp() {
  const [state, hide] = useInstall();
  const [steps, setSteps] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  if (state.kind === 'hidden') return null;

  async function install() {
    if (state.kind === 'ios') {
      setSteps(true);
      return;
    }
    if (state.kind !== 'prompt') return;
    setProblem(null);
    try {
      await state.event.prompt();
      await state.event.userChoice;
      // The event can be used only once, so the button goes whatever the answer.
      hide();
    } catch {
      setProblem('The install could not start. Use the browser menu: “Install app”.');
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => void install()}
        className="flex min-h-11 w-full items-center gap-3 rounded-lg border border-white/[0.12] px-3 text-left text-sm font-semibold text-sand transition-colors hover:bg-white/[0.06] focus-ring-on-dark"
      >
        <svg
          viewBox="0 0 20 20"
          aria-hidden="true"
          className="size-[1.125rem] shrink-0 text-apricot"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.7}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect x="5.5" y="2.5" width="9" height="15" rx="2" />
          <path d="M10 6.5v5M7.8 9.5 10 11.7l2.2-2.2M9 15h2" />
        </svg>
        Install app
      </button>
      {problem && <p className="px-1 pt-1.5 text-xs text-apricot">{problem}</p>}

      {steps && (
        <Sheet
          eyebrow="Install"
          title="Add SeranDesk to your Home Screen"
          titleId="install-title"
          onClose={() => setSteps(false)}
          width="max-w-md"
        >
          <ol className="flex flex-col gap-4 px-6 py-6 text-[0.9375rem] text-ink">
            <Step n={1}>
              In Safari, tap <strong>Share</strong>{' '}
              <svg
                viewBox="0 0 20 20"
                aria-label="the Share icon"
                role="img"
                className="inline size-5 align-text-bottom text-lagoon"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.7}
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M10 2.5v10M6.5 6 10 2.5 13.5 6M6 9H4.5v8.5h11V9H14" />
              </svg>{' '}
              at the bottom of the screen (at the top on an iPad).
            </Step>
            <Step n={2}>
              Scroll down and tap <strong>Add to Home Screen</strong>, then <strong>Add</strong>.
            </Step>
            <Step n={3}>
              Open SeranDesk from its new icon. It opens full screen, like any other app.
            </Step>
          </ol>
          <p className="border-t border-sand-deep px-6 py-4 text-sm text-ink-soft">
            Using Chrome on iPhone? Open this page in Safari first: only Safari can add it.
          </p>
        </Sheet>
      )}
    </>
  );
}

function Step({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span
        aria-hidden="true"
        className="grid size-7 shrink-0 place-items-center rounded-full bg-lagoon/10 text-sm font-semibold text-lagoon"
      >
        {n}
      </span>
      <span className="pt-0.5 leading-relaxed">{children}</span>
    </li>
  );
}
