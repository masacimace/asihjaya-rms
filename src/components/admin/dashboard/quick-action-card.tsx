import type { LucideIcon } from "lucide-react";

export const quickActionClassName =
  "group flex min-h-28 flex-col items-center justify-center rounded-xl border border-[var(--border)] px-2 py-3 text-center transition hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]";

export function QuickActionContent({
  icon: Icon,
  label,
  description,
}: {
  icon: LucideIcon;
  label: string;
  description: string;
}) {
  return (
    <>
      <Icon className="size-5 text-[var(--accent)] transition-transform group-hover:scale-105" />
      <span className="mt-2 text-xs font-semibold text-neutral-900">
        {label}
      </span>
      <span className="mt-1 line-clamp-2 min-h-8 max-w-28 text-[10px] leading-4 text-balance text-[var(--muted)]">
        {description}
      </span>
    </>
  );
}
