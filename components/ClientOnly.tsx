'use client';
import { useEffect, useState, type ReactNode } from 'react';

/**
 * Renders children only after mount. The workspace shells out to Supabase session state and
 * time-relative labels, so server HTML and the first client paint can legitimately differ.
 * Skipping SSR for this subtree removes that mismatch instead of papering over it, and the
 * workspace renders nothing useful until the session loads anyway.
 */
export default function ClientOnly({ children, fallback = null }: { children: ReactNode; fallback?: ReactNode }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  return mounted ? <>{children}</> : <>{fallback}</>;
}
