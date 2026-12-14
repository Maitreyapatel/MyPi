/** The π mark. Needs only the theme's tokens, and its size comes from where it is used. */
export function Logo() {
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true">
      <circle cx="32" cy="32" r="30" fill="var(--brand)" />
      <g fill="none" stroke="var(--brand-ink)" strokeWidth="5.6" strokeLinecap="round">
        <path d="M15 25.5c2.2-4.2 5.4-5.8 10.4-5.8H50" />
        <path d="M27.2 20.4c0 9.4-1.6 16.2-6.2 24.4" />
        <path d="M40.6 20.4v18.4c0 4.1 1.6 5.8 4.8 5.8" />
      </g>
    </svg>
  );
}
