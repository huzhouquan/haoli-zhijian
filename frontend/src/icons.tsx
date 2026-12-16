import type { ReactNode } from 'react';

const drawings: Record<string, ReactNode> = {
  arrow: <path d="M4 8h11m-4-4 4 4-4 4" />,
  left: <path d="M10 4 6 8l4 4" />,
  right: <path d="m6 4 4 4-4 4" />,
  back: <path d="M12 8H3m4-4L3 8l4 4" />,
  plus: <path d="M8 3v10M3 8h10" />,
  minus: <path d="M3 8h10" />,
  fit: <path d="M6 2.5H2.5V6m7.5-3.5h3.5V6m0 4v3.5H10m-4 0H2.5V10" />,
  frame: <><path d="M6 2.5H2.5V6m7.5-3.5h3.5V6m0 4v3.5H10m-4 0H2.5V10" /><path d="M6 8h4M8 6v4" /></>,
  marker: <><circle cx="8" cy="8" r="4" /><path d="M8 1.5v3m0 7v3m-6.5-6.5h3m7 0h3" /></>,
  map: <path d="m2 4 4-2 4 2 4-2v10l-4 2-4-2-4 2Zm4-2v10m4-8v10" />,
  panel: <><rect x="2" y="3" width="12" height="10" rx="1" /><path d="M10 3v10" /></>,
  pin: <><path d="M11.8 6.2C11.8 8.8 8 13.5 8 13.5S4.2 8.8 4.2 6.2a3.8 3.8 0 1 1 7.6 0Z" /><circle cx="8" cy="6.1" r="1.15" /></>,
  layers: <><path d="M2 6 8 2.5 14 6 8 9.5 2 6Z" /><path d="m2 9 6 3.5L14 9m-12 3 6 3.5 6-3.5" /></>,
  note: <><path d="M12.5 8.5v4.2a.8.8 0 0 1-.8.8H3.3a.8.8 0 0 1-.8-.8V4.3a.8.8 0 0 1 .8-.8h4.2m.3 6.7 1.7-.4 4.1-4.1-1.3-1.3-4.1 4.1-.4 1.7Z" /></>,
  check: <path d="m3.5 8 3 3 6-6" />,
};

export function Icon({ name, size = 16 }: { name: keyof typeof drawings; size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round">
      {drawings[name]}
    </svg>
  );
}
