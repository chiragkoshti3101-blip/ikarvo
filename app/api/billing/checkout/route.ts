import { NextResponse } from 'next/server';
import { requireActor } from '@/lib/auth';
import { appUrl, featureStatus } from '@/lib/env';
import { fail, readJson, str } from '@/lib/http';
import { stripe } from '@/lib/stripe';
import { isPlanId, stripePriceId, type Cycle } from '@/lib/plans';
export const runtime = 'nodejs';
export async function POST(req: Request) {
  const f = featureStatus().stripe; if (!f.ok) return fail(503, 'Paid plans are coming soon. Everything in the free plan works today.', ['billing']);
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const b = await readJson(req).catch(() => null);
  const plan = isPlanId(b?.plan) && b.plan !== 'free' ? b.plan : 'pro';
  const cycle: Cycle = str(b?.cycle, 20) === 'annual' ? 'annual' : 'monthly';
  const price = stripePriceId(plan, cycle);
  if (!price) return fail(503, `Checkout for ${plan} (${cycle}) is not configured yet.`, [`STRIPE_PRICE_${plan.toUpperCase()}_${cycle.toUpperCase()}`]);
  const base = appUrl(new URL(req.url).origin);
  try {
    const s = await stripe('checkout/sessions', { mode: 'subscription', 'line_items[0][price]': price, 'line_items[0][quantity]': '1',
      success_url: `${base}/app?view=billing&checkout=success`, cancel_url: `${base}/app?view=billing&checkout=cancel`,
      client_reference_id: actor.id, allow_promotion_codes: 'true',
      'metadata[plan]': plan, 'metadata[cycle]': cycle, 'subscription_data[metadata][plan]': plan, 'subscription_data[metadata][cycle]': cycle,
      ...(actor.email && !actor.preview ? { customer_email: actor.email } : {}) });
    return NextResponse.json({ url: s.url, plan, cycle });
  } catch (e) { return fail(502, e instanceof Error ? e.message : 'Stripe request failed.'); }
}
