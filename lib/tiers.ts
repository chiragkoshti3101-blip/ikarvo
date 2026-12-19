/** Power tiers for the builder. Shared by the client (picker) and the server (model, budget).
 *  Copy stays provider-neutral: the actual model is resolved per provider on the server and
 *  shown from the build result, so no tier promises a model the active provider cannot run. */
export type Tier = 'fast' | 'pro' | 'max';
export const TIERS: Tier[] = ['fast', 'pro', 'max'];
export const TIER_INFO: Record<Tier, { label: string; icon: string; badge: string; desc: string }> = {
  fast: { label: 'Fast', icon: 'bolt', badge: '1 pass', desc: 'Quick build on the fastest model. Best for drafts.' },
  pro: { label: 'Pro', icon: 'spark', badge: 'Staged build', desc: 'Design system first, then screens and data, stage by stage.' },
  max: { label: 'Max', icon: 'layers', badge: '+ validation repair', desc: 'Staged build on the strongest configured model, then checked and repaired.' },
};
export const isTier = (x: unknown): x is Tier => TIERS.includes(x as Tier);
