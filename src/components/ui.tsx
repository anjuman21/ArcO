"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import { Icon, type IconName } from "./icons";

export const cx = (...c: Array<string | false | null | undefined>) => c.filter(Boolean).join(" ");

// ── Buttons ─────────────────────────────────────────────────────────────────
type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
const BUTTON_STYLES: Record<ButtonVariant, string> = {
  primary: "bg-brand-600 text-white hover:bg-brand-700 active:bg-brand-800",
  secondary: "bg-neutral-100 text-neutral-800 hover:bg-neutral-200",
  ghost: "bg-transparent text-neutral-700 hover:bg-neutral-100",
  danger: "bg-error-50 text-error-700 hover:bg-[#fee2e2]",
};

export function Button({
  variant = "secondary",
  size = "md",
  icon,
  loading,
  children,
  className,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: "sm" | "md"; icon?: IconName; loading?: boolean }) {
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cx(
        "inline-flex shrink-0 items-center justify-center gap-2 rounded-input font-medium transition-colors",
        "disabled:cursor-not-allowed disabled:opacity-50",
        size === "md" ? "h-12 px-4 text-body" : "h-8 px-2 text-support",
        BUTTON_STYLES[variant],
        className,
      )}
    >
      {loading ? <Spinner size={size === "md" ? 20 : 16} /> : icon ? <Icon name={icon} size={size === "md" ? 20 : 16} /> : null}
      {children}
    </button>
  );
}

export function IconButton({
  icon,
  label,
  className,
  size = "md",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { icon: IconName; label: string; size?: "sm" | "md" }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...rest}
      className={cx(
        "inline-flex shrink-0 items-center justify-center rounded-input text-neutral-600 transition-colors hover:bg-neutral-100 hover:text-neutral-900 disabled:cursor-not-allowed disabled:opacity-40",
        size === "md" ? "size-12" : "size-8",
        className,
      )}
    >
      <Icon name={icon} size={size === "md" ? 24 : 20} />
    </button>
  );
}

// ── Switch ──────────────────────────────────────────────────────────────────
export function Switch({
  checked,
  onChange,
  label,
  description,
  disabled,
  hideLabel,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  description?: ReactNode;
  disabled?: boolean;
  hideLabel?: boolean;
}) {
  const id = useId();
  const control = (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={hideLabel ? label : undefined}
      aria-describedby={description ? `${id}-d` : undefined}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx(
        "relative inline-flex h-6 w-10 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50",
        checked ? "bg-brand-600" : "bg-neutral-300",
      )}
    >
      <span className={cx("inline-block size-4 rounded-full bg-white transition-transform", checked ? "translate-x-5" : "translate-x-1")} />
    </button>
  );
  if (hideLabel) return control;
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor={id} className="text-body font-medium text-neutral-900">
          {label}
        </label>
        {description && (
          <p id={`${id}-d`} className="text-support text-neutral-500">
            {description}
          </p>
        )}
      </div>
      {control}
    </div>
  );
}

// ── Fields ──────────────────────────────────────────────────────────────────
const inputBase =
  "w-full rounded-input bg-neutral-100 px-4 text-body text-neutral-900 placeholder:text-neutral-400 transition-colors hover:bg-neutral-200/70 focus:bg-neutral-0 focus:outline-2 focus:outline-brand-600 disabled:opacity-60";

export function Field({ label, helper, error, children, id }: { label: string; helper?: ReactNode; error?: string | null; children: (id: string) => ReactNode; id?: string }) {
  const auto = useId();
  const fid = id ?? auto;
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={fid} className="text-support font-medium text-neutral-700">
        {label}
      </label>
      {children(fid)}
      {error ? (
        <p className="flex items-center gap-1 text-support text-error-700" role="alert">
          <Icon name="error" size={16} /> {error}
        </p>
      ) : helper ? (
        <p className="text-support text-neutral-500">{helper}</p>
      ) : null}
    </div>
  );
}

export const Input = (p: InputHTMLAttributes<HTMLInputElement>) => <input {...p} className={cx(inputBase, "h-12", p.className)} />;
export const Textarea = (p: TextareaHTMLAttributes<HTMLTextAreaElement>) => (
  <textarea {...p} className={cx(inputBase, "min-h-24 py-2 leading-6", p.className)} />
);
export const Select = ({ children, ...p }: SelectHTMLAttributes<HTMLSelectElement>) => (
  <select {...p} className={cx(inputBase, "h-12 appearance-none pr-8 bg-[url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 -960 960 960%22 width=%2220%22><path fill=%22%2364748b%22 d=%22M480-371.69 267.69-584 296-612.31l184 184 184-184L692.31-584 480-371.69Z%22/></svg>')] bg-[right_12px_center] bg-no-repeat", p.className)}>
    {children}
  </select>
);

// ── Status chip (icon + label, never colour alone) ─────────────────────────
export type Tone = "success" | "warning" | "error" | "info" | "neutral" | "brand";
const TONES: Record<Tone, string> = {
  success: "bg-success-50 text-success-700",
  warning: "bg-warning-50 text-warning-700",
  error: "bg-error-50 text-error-700",
  info: "bg-info-50 text-info-700",
  neutral: "bg-neutral-100 text-neutral-600",
  brand: "bg-brand-100 text-brand-800",
};
export function Chip({ tone = "neutral", icon, children, spin, className }: { tone?: Tone; icon?: IconName; children: ReactNode; spin?: boolean; className?: string }) {
  return (
    <span className={cx("inline-flex h-6 shrink-0 items-center gap-1 rounded-chip px-2 text-meta font-medium whitespace-nowrap", TONES[tone], className)}>
      {icon && <Icon name={icon} size={16} className={spin ? "animate-spin" : undefined} />}
      {children}
    </span>
  );
}

export function Spinner({ size = 20, label }: { size?: number; label?: string }) {
  return (
    <span role={label ? "status" : undefined} className="inline-flex">
      <Icon name="progress_activity" size={size} className="animate-spin" />
      {label && <span className="sr-only">{label}</span>}
    </span>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cx("animate-pulse rounded-tile bg-neutral-200/70", className)} />;
}

export function EmptyState({ icon, title, body, action }: { icon: IconName; title: string; body?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-6 px-6 py-12 text-center">
      <span className="flex size-12 items-center justify-center rounded-full bg-brand-50 text-brand-600">
        <Icon name={icon} />
      </span>
      <div className="flex max-w-md flex-col gap-1">
        <h2 className="text-section font-semibold text-neutral-900">{title}</h2>
        {body && <p className="text-support text-neutral-500">{body}</p>}
      </div>
      {action}
    </div>
  );
}

export function Notice({ tone = "info", icon, title, children, action, className }: { tone?: Tone; icon?: IconName; title?: string; children?: ReactNode; action?: ReactNode; className?: string }) {
  const defaultIcon: Record<Tone, IconName> = { success: "check_circle", warning: "warning", error: "error", info: "info", neutral: "info", brand: "info" };
  return (
    <div className={cx("flex items-start gap-4 rounded-tile p-4", TONES[tone], className)} role={tone === "error" ? "alert" : undefined}>
      <Icon name={icon ?? defaultIcon[tone]} size={20} className="mt-0.5 shrink-0" />
      <div className="flex min-w-0 flex-1 flex-col gap-1 text-support">
        {title && <p className="font-semibold">{title}</p>}
        {children && <div className="text-neutral-700">{children}</div>}
      </div>
      {action}
    </div>
  );
}

// ── Dialog (native <dialog>: focus trap, Esc to close) ─────────────────────
export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  wide,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      className={cx(
        "m-auto max-h-[calc(100dvh-32px)] w-[calc(100vw-32px)] overflow-hidden rounded-card bg-neutral-0 p-0 text-neutral-900",
        wide ? "max-w-[720px]" : "max-w-[520px]",
      )}
    >
      {open && (
        <div className="flex max-h-[calc(100dvh-32px)] flex-col gap-8 p-6 sm:p-8">
          <header className="flex items-start justify-between gap-4">
            <div className="flex flex-col gap-1">
              <h2 id={titleId} className="text-title font-semibold">
                {title}
              </h2>
              {description && <p className="text-support text-neutral-500">{description}</p>}
            </div>
            <IconButton icon="close" label="Close" onClick={onClose} className="-mr-2 -mt-2" />
          </header>
          <div className="-mx-1 flex min-h-0 flex-col gap-6 overflow-y-auto px-1">{children}</div>
          {footer && <footer className="flex flex-wrap justify-end gap-2">{footer}</footer>}
        </div>
      )}
    </dialog>
  );
}

export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  danger,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant={danger ? "danger" : "primary"}
            loading={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
                onClose();
              } finally {
                setBusy(false);
              }
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="text-body text-neutral-700">{body}</div>
    </Dialog>
  );
}

// ── Toasts ──────────────────────────────────────────────────────────────────
type Toast = { id: number; tone: Tone; message: string };
const ToastCtx = createContext<(message: string, tone?: Tone) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((message: string, tone: Tone = "neutral") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-3), { id, tone, message }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex flex-col items-center gap-2 px-4">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={cx(
              "pointer-events-auto flex max-w-md items-center gap-2 rounded-tile px-4 py-2 text-support font-medium shadow-lg shadow-neutral-900/10",
              t.tone === "error" ? "bg-error-600 text-white" : t.tone === "success" ? "bg-neutral-900 text-white" : "bg-neutral-900 text-white",
            )}
          >
            <Icon name={t.tone === "error" ? "error" : t.tone === "success" ? "check_circle" : "info"} size={20} />
            {t.message}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

// ── Layout helpers ──────────────────────────────────────────────────────────
export function PageHeader({ title, description, action }: { title: string; description?: ReactNode; action?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div className="flex max-w-2xl flex-col gap-1">
        <h1 className="text-title font-semibold text-neutral-900">{title}</h1>
        {description && <p className="text-support text-neutral-500">{description}</p>}
      </div>
      {action}
    </header>
  );
}

/** Grey panel that holds white tiles. */
export function Panel({ title, description, action, children, className }: { title?: string; description?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx("flex flex-col gap-6 rounded-card bg-neutral-200/50 p-4 sm:p-6", className)}>
      {(title || action) && (
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex flex-col gap-1">
            {title && <h2 className="text-section font-semibold text-neutral-900">{title}</h2>}
            {description && <p className="text-support text-neutral-500">{description}</p>}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function Tile({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx("flex flex-col gap-4 rounded-tile bg-neutral-0 p-4 sm:p-6", className)}>{children}</div>;
}
