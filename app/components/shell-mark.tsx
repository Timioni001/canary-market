/** The canary mark. Monochrome: takes the current text colour, so it is black in light mode and white in dark mode. */
export function Mark({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden>
      <path fill="currentColor" fillRule="evenodd" d="M20 5.5a7 7 0 0 1 6.6 4.6L30.5 11.5l-3.8 1.5A7 7 0 0 1 22 18.4C21.3 24.6 15.6 29 7.4 29H2.5c3.2-2 5.1-4.6 5.6-7.7C8.9 12.6 13.3 5.5 20 5.5ZM21.2 11.2a1.5 1.5 0 1 0 0 .01Z" />
    </svg>
  );
}
