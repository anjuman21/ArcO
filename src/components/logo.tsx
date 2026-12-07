export function Logo({ compact }: { compact?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span aria-hidden className="flex size-8 items-center justify-center rounded-chip bg-brand-600 text-white">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none">
          <path d="M4 17a8 8 0 0 1 16 0" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
          <circle cx="12" cy="17" r="2.5" fill="currentColor" />
        </svg>
      </span>
      {!compact && <span className="text-section font-semibold tracking-tight text-neutral-900">ArcO</span>}
    </span>
  );
}
