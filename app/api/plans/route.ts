import { NextResponse } from 'next/server';
import { plans } from '@/lib/plans';
import { CREDIT_COSTS } from '@/lib/credits';
export const dynamic = 'force-dynamic';
/** Public pricing: tiers, add-ons, whether checkout is live, and the credit price list. No secrets. */
export async function GET() {
  const p = plans();
  return NextResponse.json({ plans: p.plans, addons: p.addons, checkout: p.checkout, configurable: [], costs: CREDIT_COSTS });
}
