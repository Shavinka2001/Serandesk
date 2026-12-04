'use client';

import { useEffect, useId, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { EmptyState, Notice, PageHeader, SmallButton } from '../../../components/ui';
import { BusinessMark, useWorkspace, type WorkspaceBusiness } from '../../../components/workspace';
import { api } from '@/lib/api';
import { errorsFrom } from '@/lib/check-in';
import { friendly, type ApiFailure } from '@/lib/messages';
import { formatPhone, normalizePhone } from '@/lib/whatsapp';

/**
 * The villa's own settings: its logo, and how guests reach it.
 *
 * The logo is shown in the top bar and on every guest's bill; the address,
 * phone and email are printed on the bill. Only the Owner changes them.
 *
 * A chosen logo is prepared in the browser before it is sent - scaled to fit
 * 512 pixels and re-encoded - so a 6 MB photo from a phone, or an SVG from a
 * designer, both arrive as a small, plain image the API accepts. Nothing is
 * saved until the Owner has seen the preview and pressed Save.
 */

export default function SettingsPage() {
  const { role, business } = useWorkspace();

  if (role !== 'OWNER') {
    return (
      <>
        <PageHeader title="Settings" />
        <EmptyState title="Settings are for the Owner">
          The villa’s logo and contact details are changed by its Owner.
        </EmptyState>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Settings"
        hint="Your villa’s logo and contact details. Guests see them on their bill."
      />
      <div className="mt-6 grid gap-8 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] xl:items-start">
        <LogoCard key={business.logo?.key ?? 'none'} />
        <DetailsCard />
      </div>
    </>
  );
}

function Card({
  title,
  hint,
  children,
  id,
}: {
  title: string;
  hint: string;
  children: ReactNode;
  id: string;
}) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <div>
        <h2 id={id} className="font-semibold text-ink">
          {title}
        </h2>
        <p className="text-sm text-ink-soft">{hint}</p>
      </div>
      <div className="flex flex-col gap-5 rounded-2xl border border-sand-deep bg-porcelain p-5 sm:p-6">
        {children}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ *
 * Logo
 * ------------------------------------------------------------------ */

const MAX_SOURCE_BYTES = 15 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 512 * 1024;
const MIN_SIDE = 64;

type Prepared = { blob: Blob; url: string; width: number; height: number };

function LogoCard() {
  const { businessId, business, setBusiness } = useWorkspace();
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);

  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  // The preview's object URL is let go when it is replaced or the page closes.
  useEffect(() => {
    if (!prepared) return;
    return () => URL.revokeObjectURL(prepared.url);
  }, [prepared]);

  async function choose(file: File | undefined) {
    if (!file) return;
    setError(null);
    setPreparing(true);
    try {
      setPrepared(await prepareLogo(file));
    } catch (reason) {
      setPrepared(null);
      setError(
        reason instanceof LogoProblem
          ? reason.message
          : 'That image could not be read. Try a PNG or JPEG.',
      );
    } finally {
      setPreparing(false);
      if (input.current) input.current.value = '';
    }
  }

  async function save() {
    if (!prepared) return;
    setSaving(true);
    setError(null);
    const result = await api.uploadLogo(businessId, prepared.blob);
    setSaving(false);
    if (result.ok) {
      // The card is keyed on the logo, so it starts fresh with the new one.
      setBusiness(result.data.business);
      return;
    }
    const failure = result as ApiFailure;
    setError(
      failure.status === 413
        ? 'The image is too large to send. Choose a smaller one.'
        : (errorsFrom(failure.detail)?.logo ?? friendly(failure, 'logo')),
    );
  }

  async function remove() {
    setRemoving(true);
    setError(null);
    const result = await api.removeLogo(businessId);
    setRemoving(false);
    setConfirmRemove(false);
    if (result.ok) setBusiness(result.data.business);
    else setError(friendly(result as ApiFailure, 'logo'));
  }

  function onDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    setDragging(false);
    void choose(event.dataTransfer.files[0]);
  }

  const shown: Pick<WorkspaceBusiness, 'displayName' | 'logo'> = business;

  return (
    <Card
      id="logo-title"
      title="Logo"
      hint="Shown in the top bar and at the head of every guest’s bill."
    >
      {/* What it looks like where it is used: on the bill, and in the bar. */}
      <div className="grid gap-3 sm:grid-cols-2">
        <Preview label="On the guest’s bill">
          <div className="flex items-center gap-3">
            {prepared ? (
              // eslint-disable-next-line @next/next/no-img-element -- a local preview
              <img
                src={prepared.url}
                alt="New logo"
                className="size-16 shrink-0 rounded-2xl border border-sand-deep bg-porcelain object-contain p-0.5"
              />
            ) : (
              <BusinessMark business={shown} size="lg" />
            )}
            <p className="min-w-0 font-display text-xl text-ink break-anywhere">
              {business.displayName}
            </p>
          </div>
        </Preview>
        <Preview label="In the top bar">
          <div className="flex items-center gap-2.5">
            {prepared ? (
              // eslint-disable-next-line @next/next/no-img-element -- a local preview
              <img
                src={prepared.url}
                alt=""
                className="size-8 shrink-0 rounded-lg border border-sand-deep bg-porcelain object-contain p-0.5"
              />
            ) : (
              <BusinessMark business={shown} />
            )}
            <span className="truncate text-[0.9375rem] font-semibold text-ink">
              {business.displayName}
            </span>
          </div>
        </Preview>
      </div>

      {prepared ? (
        <div className="flex flex-col gap-3 rounded-xl bg-sand-soft px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-ink">
            New logo ready, {prepared.width} × {prepared.height}, {formatBytes(prepared.blob.size)}.
          </p>
          <div className="flex shrink-0 gap-2">
            <SmallButton pending={saving} onClick={() => void save()}>
              Save logo
            </SmallButton>
            <SmallButton disabled={saving} onClick={() => setPrepared(null)}>
              Cancel
            </SmallButton>
          </div>
        </div>
      ) : (
        <label
          htmlFor={inputId}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={`flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed px-4 py-7 text-center transition-colors focus-within:border-lagoon ${
            dragging
              ? 'border-lagoon bg-lagoon/5'
              : 'border-sand-deep hover:border-lagoon/50 hover:bg-sand-soft'
          }`}
        >
          <svg
            viewBox="0 0 24 24"
            aria-hidden="true"
            className="size-7 text-lagoon"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M12 15V4M7.5 8.5 12 4l4.5 4.5M4.5 15v3.5A1.5 1.5 0 0 0 6 20h12a1.5 1.5 0 0 0 1.5-1.5V15" />
          </svg>
          <span className="text-sm font-semibold text-ink">
            {preparing ? 'Preparing…' : business.logo ? 'Choose a new logo' : 'Choose a logo'}
          </span>
          <span className="text-xs text-ink-soft">
            or drop it here · PNG, JPEG, WebP or SVG · a square or wide logo works best
          </span>
          <input
            ref={input}
            id={inputId}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/svg+xml"
            disabled={preparing}
            onChange={(event) => void choose(event.target.files?.[0])}
            className="sr-only"
          />
        </label>
      )}

      {error && <Notice tone="error">{error}</Notice>}

      {business.logo && !prepared && (
        <div className="flex flex-wrap items-center gap-2 border-t border-sand-deep pt-4">
          {confirmRemove ? (
            <>
              <p className="text-sm text-ink">Remove the logo? Bills will show the name alone.</p>
              <SmallButton tone="danger" pending={removing} onClick={() => void remove()}>
                Remove
              </SmallButton>
              <SmallButton disabled={removing} onClick={() => setConfirmRemove(false)}>
                Keep it
              </SmallButton>
            </>
          ) : (
            <SmallButton tone="danger" onClick={() => setConfirmRemove(true)}>
              Remove logo
            </SmallButton>
          )}
        </div>
      )}
    </Card>
  );
}

function Preview({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-sand-deep px-4 py-3.5">
      <p className="text-[0.6875rem] font-semibold tracking-[0.12em] text-ink-soft uppercase">
        {label}
      </p>
      {children}
    </div>
  );
}

class LogoProblem extends Error {}

/**
 * A chosen file as a logo the API accepts: at most 512 pixels on its longer
 * side, WebP where the browser can write it and PNG where it cannot (both
 * keep a transparent background), and under 512 KB.
 */
async function prepareLogo(file: File): Promise<Prepared> {
  if (!/^image\/(png|jpeg|webp|svg\+xml)$/.test(file.type)) {
    throw new LogoProblem('Choose a PNG, JPEG, WebP or SVG image.');
  }
  if (file.size > MAX_SOURCE_BYTES) {
    throw new LogoProblem('That file is over 15 MB. Choose a smaller image.');
  }

  const source = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = source;
    try {
      await image.decode();
    } catch {
      throw new LogoProblem('That image could not be read. It may be damaged; try another file.');
    }

    const svg = file.type === 'image/svg+xml';
    // An SVG without its own size is drawn as a square.
    const width = image.naturalWidth || (svg ? 512 : 0);
    const height = image.naturalHeight || (svg ? 512 : 0);
    if (!svg && Math.min(width, height) < MIN_SIDE) {
      throw new LogoProblem(
        `That image is only ${width} × ${height} pixels. Use one at least ${MIN_SIDE} pixels across, so it stays sharp.`,
      );
    }

    for (const side of [512, 384, 256]) {
      const longest = Math.max(width, height);
      // A photo is only ever made smaller; an SVG is a drawing, so it is
      // drawn at the size we keep.
      const scale = svg ? side / longest : Math.min(1, side / longest);
      const drawWidth = Math.max(1, Math.round(width * scale));
      const drawHeight = Math.max(1, Math.round(height * scale));
      // A very wide or tall logo is centred on a transparent strip, so
      // neither side is under the smallest the API keeps.
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(MIN_SIDE, drawWidth);
      canvas.height = Math.max(MIN_SIDE, drawHeight);
      const context = canvas.getContext('2d');
      if (!context)
        throw new LogoProblem('This browser could not prepare the image. Try another browser.');
      context.imageSmoothingQuality = 'high';
      context.drawImage(
        image,
        Math.round((canvas.width - drawWidth) / 2),
        Math.round((canvas.height - drawHeight) / 2),
        drawWidth,
        drawHeight,
      );

      let blob = await toBlob(canvas, 'image/webp', 0.92);
      if (!blob || blob.type !== 'image/webp') blob = await toBlob(canvas, 'image/png');
      if (!blob)
        throw new LogoProblem('This browser could not prepare the image. Try another browser.');
      if (blob.size <= MAX_UPLOAD_BYTES) {
        return { blob, url: URL.createObjectURL(blob), width: canvas.width, height: canvas.height };
      }
    }
    throw new LogoProblem(
      'That image is too detailed to make small enough. Try a simpler version of the logo.',
    );
  } finally {
    URL.revokeObjectURL(source);
  }
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

function formatBytes(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${Math.round(bytes / 1024)} KB`;
}

/* ------------------------------------------------------------------ *
 * Details
 * ------------------------------------------------------------------ */

type Fields = { displayName: string; address: string; contactPhone: string; contactEmail: string };

function fieldsOf(business: WorkspaceBusiness): Fields {
  return {
    displayName: business.displayName,
    address: business.address ?? '',
    contactPhone: business.contactPhone ? formatPhone(business.contactPhone) : '',
    contactEmail: business.contactEmail ?? '',
  };
}

function DetailsCard() {
  const { businessId, business, setBusiness } = useWorkspace();
  const [fields, setFields] = useState<Fields>(() => fieldsOf(business));
  const [errors, setErrors] = useState<Partial<Record<keyof Fields, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const original = fieldsOf(business);
  const dirty = (Object.keys(fields) as (keyof Fields)[]).some(
    (key) => fields[key].trim() !== original[key].trim(),
  );

  const phone = fields.contactPhone.trim() ? normalizePhone(fields.contactPhone) : null;

  function set(key: keyof Fields, value: string) {
    setFields((current) => ({ ...current, [key]: value }));
    setSaved(false);
    if (errors[key]) setErrors((current) => ({ ...current, [key]: undefined }));
  }

  async function save() {
    const next: Partial<Record<keyof Fields, string>> = {};
    if (fields.displayName.trim().length < 2)
      next.displayName = 'Enter the villa’s name, at least 2 characters.';
    if (fields.contactPhone.trim() && !phone) {
      next.contactPhone = 'Enter a phone number like +94 77 123 4567 or 077 123 4567.';
    }
    if (
      fields.contactEmail.trim() &&
      !/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(fields.contactEmail.trim())
    ) {
      next.contactEmail = 'Enter an email address like stay@yourvilla.com.';
    }
    setErrors(next);
    setFormError(null);
    if (Object.keys(next).length) return;

    setSaving(true);
    const result = await api.updateBusiness(businessId, {
      displayName: fields.displayName,
      address: fields.address.trim() || null,
      contactPhone: fields.contactPhone.trim() || null,
      contactEmail: fields.contactEmail.trim() || null,
    });
    setSaving(false);
    if (result.ok) {
      setBusiness(result.data.business);
      setFields(fieldsOf(result.data.business));
      setSaved(true);
      return;
    }
    const failure = result as ApiFailure;
    const fieldErrors = errorsFrom(failure.detail);
    if (fieldErrors) setErrors(fieldErrors as Partial<Record<keyof Fields, string>>);
    else setFormError(friendly(failure, 'settings'));
  }

  return (
    <Card
      id="details-title"
      title="Villa details"
      hint="The name is shown everywhere; the rest is printed on guests’ bills."
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
        className="flex flex-col gap-4"
      >
        <Field id="villa-name" label="Villa name" error={errors.displayName}>
          <input
            id="villa-name"
            autoComplete="organization"
            maxLength={120}
            value={fields.displayName}
            onChange={(event) => set('displayName', event.target.value)}
            aria-invalid={errors.displayName ? true : undefined}
            className={inputClass(Boolean(errors.displayName))}
          />
        </Field>
        <Field id="villa-address" label="Address" optional error={errors.address}>
          <textarea
            id="villa-address"
            rows={3}
            maxLength={300}
            autoComplete="street-address"
            placeholder={'12 Beach Road\nHiriketiya, Dikwella'}
            value={fields.address}
            onChange={(event) => set('address', event.target.value)}
            aria-invalid={errors.address ? true : undefined}
            className={`${inputClass(Boolean(errors.address))} resize-y`}
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            id="villa-phone"
            label="Phone"
            optional
            error={errors.contactPhone}
            hint={
              phone && fields.contactPhone.trim() !== formatPhone(phone)
                ? `Saved as ${formatPhone(phone)}`
                : undefined
            }
          >
            <input
              id="villa-phone"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              placeholder="077 123 4567"
              value={fields.contactPhone}
              onChange={(event) => set('contactPhone', event.target.value)}
              aria-invalid={errors.contactPhone ? true : undefined}
              className={inputClass(Boolean(errors.contactPhone))}
            />
          </Field>
          <Field id="villa-email" label="Email" optional error={errors.contactEmail}>
            <input
              id="villa-email"
              type="email"
              inputMode="email"
              autoComplete="email"
              placeholder="stay@yourvilla.com"
              maxLength={254}
              value={fields.contactEmail}
              onChange={(event) => set('contactEmail', event.target.value)}
              aria-invalid={errors.contactEmail ? true : undefined}
              className={inputClass(Boolean(errors.contactEmail))}
            />
          </Field>
        </div>

        {formError && <Notice tone="error">{formError}</Notice>}

        <div className="flex flex-wrap items-center gap-3">
          <SmallButton type="submit" pending={saving} disabled={!dirty}>
            Save details
          </SmallButton>
          {dirty && !saving && (
            <SmallButton
              type="button"
              onClick={() => {
                setFields(original);
                setErrors({});
                setFormError(null);
              }}
            >
              Undo changes
            </SmallButton>
          )}
          {saved && !dirty && (
            <p role="status" className="text-sm text-lagoon">
              Saved.
            </p>
          )}
        </div>
      </form>
    </Card>
  );
}

function Field({
  id,
  label,
  optional = false,
  error,
  hint,
  children,
}: {
  id: string;
  label: string;
  optional?: boolean;
  error?: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {label}
        {optional && <span className="font-normal text-ink-soft"> (optional)</span>}
      </label>
      {children}
      {error ? (
        <p role="alert" className="text-sm font-medium text-rust">
          {error}
        </p>
      ) : (
        hint && <p className="text-xs text-ink-soft">{hint}</p>
      )}
    </div>
  );
}

const inputClass = (error: boolean) =>
  `w-full min-w-0 rounded-xl border bg-porcelain px-3.5 py-2.5 text-base text-ink outline-none transition-colors placeholder:text-ink-soft/55 focus-visible:ring-2 ${
    error
      ? 'border-rust focus-visible:ring-rust/20'
      : 'border-sand-deep focus-visible:border-lagoon focus-visible:ring-lagoon/40'
  }`;
