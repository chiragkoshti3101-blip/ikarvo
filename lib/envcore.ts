// Leaf module: reads process.env only. Kept dependency-free so lib/env.ts and lib/aiprovider.ts
// can both use it without an import cycle.
export const envValue = (k: string) => (process.env[k] ?? '').trim();
