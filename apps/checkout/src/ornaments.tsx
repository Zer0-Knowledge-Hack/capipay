import type { View } from "./session";

// Payment states from the brand guide (section 5): how far the head has surfaced. Built from the logo's own
// parts, and decorative: a word always says the state too.

const COLOR: Record<View, string> = {
  waiting: "var(--ink-muted)",
  checking: "var(--ink-muted)",
  partial: "var(--brand-text)",
  late: "var(--brand-text)",
  paid: "currentColor",
  expired: "var(--border)",
  refunded: "var(--border)",
};

/** Where the head starts: 0 is fully out of the water, null is not there. */
const HEAD: Record<View, number | null> = { waiting: null, checking: null, partial: 18, late: 18, paid: 0, expired: null, refunded: null };

export function StateOrnament({ view }: { view: View }) {
  const color = COLOR[view];
  const head = HEAD[view];
  const ripples = view === "waiting" || view === "checking";
  return (
    <svg className={`ornament ornament--${view}`} viewBox="0 20 100 72" aria-hidden="true" focusable="false">
      <defs>
        <mask id="ornament-eye">
          <rect width="100" height="62" fill="white" />
          <circle cx="61" cy={45 + (head ?? 0)} r="5.5" fill="black" />
        </mask>
      </defs>
      {head !== null && (
        <g fill={color} mask="url(#ornament-eye)">
          <circle cx="36" cy={34 + head} r="8" />
          <path d="M20 62 V54 A22 22 0 0 1 42 32 H70 A12 12 0 0 1 82 44 V62 Z" transform={`translate(0 ${head})`} />
        </g>
      )}
      <g stroke={color} strokeLinecap="round">
        <line x1="8" x2="92" y1="62" y2="62" strokeWidth="12" />
        {ripples && <line className="ripple" x1="26" x2="74" y1="76" y2="76" strokeWidth="6" />}
        {ripples && <line className="ripple" x1="38" x2="62" y1="87" y2="87" strokeWidth="6" />}
      </g>
    </svg>
  );
}

/** Lake pattern: rows of short water strokes behind the header. */
export function LakePattern() {
  return (
    <svg className="lake" width="100%" height="100%" aria-hidden="true" focusable="false">
      <pattern id="lake" width="96" height="36" patternUnits="userSpaceOnUse">
        <g stroke="var(--capi-manteca)" strokeOpacity="0.3" strokeWidth="5" strokeLinecap="round">
          <line x1="8" x2="38" y1="9" y2="9" />
          <line x1="56" x2="84" y1="27" y2="27" />
        </g>
      </pattern>
      <rect width="100%" height="100%" fill="url(#lake)" />
    </svg>
  );
}
