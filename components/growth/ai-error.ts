/**
 * Turns whatever a tab caught (ApiError, TypeError, string, odd JSON shape) into a short, user-facing
 * note. Pure and import-free so it can be unit-tested with plain node.
 *
 * Rule of thumb: a quota hit or a network blip must read as "try again in a bit", never as a crash,
 * and must never surface the generic "Something went wrong" error-boundary wording.
 */
export type AiErrorKind = 'quota' | 'setup' | 'auth' | 'validation' | 'network' | 'shape' | 'unknown';

export type AiErrorInfo = {
  kind: AiErrorKind;
  title: string;
  message: string;
  /** Show a Retry button: the same request can plausibly succeed soon. */
  retryable: boolean;
  /** Optional second line with reassurance / next step. */
  hint?: string;
  /** Server-reported env keys or setup steps, when the API sent them. */
  setup?: string[];
  /** Original message, useful for a "details" line. */
  detail?: string;
};

export const QUOTA_MESSAGE =
  'Hourly AI limit reached — visibility checks and other AI runs resume when the limit resets. Nothing was charged, and saved results are still here.';
export const QUOTA_HINT = 'You can retry shortly. Site crawl, backlinks and the weekly report use no AI quota.';

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const trunc = (s: string, n = 240): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function describeAiError(err: unknown): AiErrorInfo {
  const e = (err && typeof err === 'object' ? err : {}) as Record<string, unknown>;
  const message = str(e.message) || (typeof err === 'string' ? str(err) : '');
  const low = message.toLowerCase();
  const status = num(e.status);
  const code = str(e.code);
  const setup = Array.isArray(e.setup) ? e.setup.filter((x): x is string => typeof x === 'string') : [];

  // 1) Quota / rate limit: by far the most common "the tab broke" report; keep it calm and retryable.
  if (status === 429 || /\b429\b|quota|rate.?limit|too many requests|limit reached|exceeded (your|the) limit/i.test(low)) {
    return {
      kind: 'quota',
      title: 'Hourly AI limit reached',
      message: QUOTA_MESSAGE,
      hint: QUOTA_HINT,
      retryable: true,
      detail: message || undefined,
    };
  }

  // 2) Feature simply has no provider key on this deployment.
  if (setup.length || status === 503 || /not configured|coming soon|no ai provider|missing (an )?api key|api key .*missing|provider is not (set|configured)/i.test(low)) {
    return {
      kind: 'setup',
      title: 'AI features are not set up on this deployment yet',
      message: 'This run needs an AI provider key on the server. The crawl, backlinks and report numbers still work, and nothing was charged.',
      hint: setup.length ? `Missing on the server: ${setup.join(', ')}` : 'Ask an admin to add the provider key, then retry.',
      setup,
      retryable: false,
      detail: message || undefined,
    };
  }

  // 3) Session expired: the button should not loop, the user must sign in again.
  if (status === 401 || status === 403 || /unauthori[sz]ed|session expired|sign in again|forbidden/i.test(low)) {
    return {
      kind: 'auth',
      title: 'Your session needs a refresh',
      message: 'Sign in again in another tab, then retry. Nothing was saved or charged.',
      retryable: false,
      detail: message || undefined,
    };
  }

  // 4) The request needs a field fixed first (this is user input, not a failure).
  if (status === 400 || ['prompts_required', 'brand_required', 'invalid_body', 'invalid_url', 'validation'].includes(code)) {
    return {
      kind: 'validation',
      title: 'One field needs a fix',
      message: message || 'Check the form above and run it again.',
      hint: code ? `Code: ${code}` : undefined,
      retryable: false,
      detail: message || undefined,
    };
  }

  // 5) Network/offline: retryable, and clearly not the user's fault.
  if (err instanceof TypeError || /failed to fetch|network ?error|load failed|fetch failed|connection (refused|reset)|offline/i.test(low)) {
    return {
      kind: 'network',
      title: 'Could not reach the server',
      message: 'Check your connection and retry — nothing was charged and your saved data is untouched.',
      retryable: true,
      detail: message || undefined,
    };
  }

  // 6) A 200 with an unexpected body, bad JSON, or a shape bug: recoverable by retrying.
  if (err instanceof SyntaxError || /json|unexpected token|unexpected shape|cannot read|undefined is not|is not a function|null is not/i.test(low)) {
    return {
      kind: 'shape',
      title: 'The AI reply came back in an unexpected shape',
      message: 'The result was not saved. Retry in a moment — nothing was charged.',
      retryable: true,
      detail: message || undefined,
    };
  }

  // 6b) The provider answered, but the document was cut off or failed validation: retry is the fix.
  //     502 is what the growth routes return for an unrepairable model answer (ShapeError), never a crash.
  if (status === 502 || /could not finish|cut off|incomplete|came back incomplete|did not match the schema|complete document|return (only )?(one |valid )?(complete )?json|truncated/i.test(low)) {
    return {
      kind: 'shape',
      title: 'The AI answer came back incomplete',
      message: 'Nothing was saved — please try again. If it keeps happening, shorten the input (fewer words, fewer items).',
      hint: 'You can retry in a moment. Nothing was charged.',
      retryable: true,
      detail: message || undefined,
    };
  }

  // 7) Last resort: still friendly, still retryable, and never the raw boundary wording.
  return {
    kind: 'unknown',
    title: 'That run could not finish',
    message: message ? trunc(message) : 'Nothing was saved or charged. Retry when you are ready.',
    hint: 'If it keeps happening, run it again with a shorter prompt.',
    retryable: true,
  };
}
