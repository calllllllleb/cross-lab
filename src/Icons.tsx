// XuShuxi
const paths = {
  cube: 'M12 2.5 3.5 7.2v9.6L12 21.5l8.5-4.7V7.2L12 2.5Zm0 9.5L3.5 7.2M12 12l8.5-4.8M12 12v9.5',
  bluetooth: 'm7 7 10 10-5 4V3l5 4L7 17',
  arrow: 'M5 12h14m-6-6 6 6-6 6',
  back: 'M19 12H5m6-6-6 6 6 6',
  left: 'm14 6-6 6 6 6',
  right: 'm10 6 6 6-6 6',
  reset: 'M3 12a9 9 0 1 1 2.6 6.4M3 6v6h6',
  play: 'm8 5.5 11 6.5-11 6.5V5.5Z',
  pause: 'M9 5.5v13m6-13v13',
  layers: 'm12 3-9 5 9 5 9-5-9-5ZM3 12l9 5 9-5M3 16l9 5 9-5',
  clock: 'M12 7v5l3 2m6-2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  target: 'M12 8v8m-4-4h8m5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  check: 'm5 12 4.5 4.5L19 7',
  grip: 'M7 7h10v10H7zM3 8V3h5m8 0h5v5m0 8v5h-5m-8 0H3v-5',
  sliders: 'M4 7h16M4 17h16M9 4v6m6 4v6',
  help: 'M9 9a3 3 0 1 1 5 2.2c-1.4 1-2 1.4-2 2.8m0 3v.1m9-5.1a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  trash: 'M4 7h16m-10 4v6m4-6v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3',
  expand: 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7',
  compass: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Zm4-14-2.2 6.2L7.6 16l2.2-6.2L16 8Z',
  alert: 'M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z',
  trend: 'M3 17l6-6 4 4 8-8m0 0h-5m5 0v5',
  x: 'M18 6 6 18M6 6l12 12',
  eye: 'M2 12s3.8-6.5 10-6.5S22 12 22 12s-3.8 6.5-10 6.5S2 12 2 12Zm10 2.8a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.6Z',
  sparkles: 'M12 3v3m0 12v3M3 12h3m12 0h3m-3.6-6.4-2.1 2.1m-6.6 6.6-2.1 2.1m0-10.8 2.1 2.1m6.6 6.6 2.1 2.1',
  harddrive: 'M4 14h16v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-4Zm0 0 2.2-8.2A2 2 0 0 1 8.1 4h7.8a2 2 0 0 1 1.9 1.8L20 14m-4 3h.01M12 17h.01',
} as const;
export function Icon({ name, size = 16 }: { name: keyof typeof paths; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={paths[name]} />
  </svg>;
}
