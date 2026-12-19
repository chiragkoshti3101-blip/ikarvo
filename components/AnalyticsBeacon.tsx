'use client';
import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { track } from './WaitlistForm';
/** Anonymous first-party pageview counts. No cookies/IDs; respects DNT + local opt-out. */
export default function AnalyticsBeacon() {
  const path = usePathname();
  useEffect(() => { if (path) track(path === '/pricing' ? 'pricing_view' : 'pageview'); }, [path]);
  return null;
}
