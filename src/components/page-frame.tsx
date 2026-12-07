import type { ReactNode } from "react";

/** White working surface for non-chat pages. */
export function PageFrame({ children }: { children: ReactNode }) {
  return (
    <div className="h-full overflow-y-auto bg-neutral-0 lg:rounded-card">
      <div className="mx-auto flex max-w-5xl flex-col gap-8 px-4 py-6 sm:px-8 sm:py-8">{children}</div>
    </div>
  );
}
