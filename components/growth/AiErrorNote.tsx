'use client';
import { describeAiError } from './ai-error';

/**
 * Error note for AI-backed tabs. A quota hit (HTTP 429) reads as a temporary limit with a Retry
 * button, never as a crash or the generic "Something went wrong" boundary text. Saved results are
 * left untouched and stay visible.
 */
export default function AiErrorNote({ error, onClose, onRetry, busy, retryLabel }: {
  error: unknown;
  onClose?: () => void;
  onRetry?: () => void;
  busy?: boolean;
  retryLabel?: string;
}) {
  if (!error) return null;
  const info = describeAiError(error);
  const tone = info.kind === 'setup' ? 'setup' : info.kind === 'network' || info.kind === 'auth' || info.kind === 'unknown' ? 'err' : '';
  return <div className={`note ${tone}`.trim()} role="alert">
    <div>
      <strong>{info.title}</strong>
      <p>{info.message}</p>
      {!!info.hint && <p className="small muted">{info.hint}</p>}
      {!!info.detail && <details><summary className="small muted">What the server said</summary><p className="small muted">{info.detail}</p></details>}
    </div>
    <div className="row">
      {onRetry && info.retryable && <button className="btn sm" disabled={!!busy} onClick={() => { if (!busy) onRetry(); }}>{busy ? 'Retrying…' : (retryLabel ?? 'Retry')}</button>}
      {onClose && <button className="btn ghost sm icon" onClick={onClose} aria-label="Dismiss">×</button>}
    </div>
  </div>;
}
