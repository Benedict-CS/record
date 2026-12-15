import {
  CALENDAR_MARKER_COLOR,
  CALENDAR_MARKER_LABEL,
  CALENDAR_MARKER_ORDER,
  type CalendarMarkerKind,
} from "@/lib/calendar-markers";

/** One tiny marker: a coloured dot, or a green check for「已完成」. */
export function CalendarMarker({ kind }: { kind: CalendarMarkerKind }) {
  if (kind === "done") {
    return (
      <svg
        viewBox="0 0 12 12"
        className="h-2.5 w-2.5 shrink-0"
        aria-hidden
        fill="none"
        stroke={CALENDAR_MARKER_COLOR.done}
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M2.5 6.4 5 8.8 9.6 3.4" />
      </svg>
    );
  }
  return (
    <span
      aria-hidden
      className="h-1.5 w-1.5 shrink-0 rounded-full"
      style={{ backgroundColor: CALENDAR_MARKER_COLOR[kind] }}
    />
  );
}

/** Always-visible key under the grid so the dots explain themselves. */
export function CalendarLegend() {
  return (
    <ul
      className="mt-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-t border-[var(--line)] pt-2.5 text-[11px] text-[var(--muted)]"
      aria-label="日曆標記說明"
    >
      {CALENDAR_MARKER_ORDER.map((kind) => (
        <li key={kind} className="inline-flex items-center gap-1">
          <span className="inline-flex h-2.5 w-2.5 items-center justify-center">
            <CalendarMarker kind={kind} />
          </span>
          {CALENDAR_MARKER_LABEL[kind]}
        </li>
      ))}
    </ul>
  );
}
