import { NextResponse } from 'next/server';
import { requireActor } from '@/lib/auth';
import { adminClient } from '@/lib/supabase/admin';
import { fail, readJson, str } from '@/lib/http';
/**
 * GET: activates any pending invites addressed to the signed-in email, then returns
 * the caller's roster (people they invited) and the workspaces they can open.
 * PATCH {email, role}: owner changes a member's role (admin/editor both write;
 * viewer is read-only — admins cannot invite, remove or bill, only the owner can).
 * DELETE ?email=: owner removes a member. DELETE ?owner=<id>: member leaves
 * that shared workspace.
 */
const ROLES = ['admin', 'editor', 'viewer'];
export async function GET() {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  if (!actor.supabase) return NextResponse.json({ me: actor.id, roster: [], workspaces: [] });
  const db = adminClient();
  if (db && actor.email) await db.from('workspace_members').update({ member_id: actor.id, status: 'active' }).eq('email', actor.email.toLowerCase()).eq('status', 'invited').neq('owner_id', actor.id);
  const { data, error } = await actor.supabase.from('workspace_members').select('owner_id,email,member_id,role,status,created_at');
  if (error) return fail(503, `Team data unavailable: ${error.message}. Has the shared-workspaces migration been applied?`);
  const roster = (data ?? []).filter(r => r.owner_id === actor.id);
  const mine = (data ?? []).filter(r => r.member_id === actor.id && r.owner_id !== actor.id && r.status === 'active');
  const workspaces = await Promise.all(mine.map(async r => { let ownerEmail = ''; if (db) { const u = await db.auth.admin.getUserById(r.owner_id); ownerEmail = u.data.user?.email ?? ''; } return { owner: r.owner_id, ownerEmail, role: r.role }; }));
  return NextResponse.json({ me: actor.id, roster, workspaces });
}
export async function PATCH(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  if (!actor.supabase) return fail(400, 'Preview mode has no team.');
  const b = await readJson(req); const email = str(b?.email, 200).toLowerCase(); const role = str(b?.role, 20);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail(400, 'Enter a valid email.');
  if (!ROLES.includes(role)) return fail(400, 'Role must be admin, editor or viewer.');
  // No RLS update policy exists for workspace_members (inserts/activation are
  // server-side by design), so role changes go through the service role,
  // hard-scoped to rows the caller owns.
  const db = adminClient(); if (!db) return fail(503, 'Role changes need the service role key on the server.', ['SUPABASE_SERVICE_ROLE_KEY']);
  const { data, error } = await db.from('workspace_members').update({ role }).eq('owner_id', actor.id).eq('email', email).select('email,role,status');
  if (error) return fail(502, error.message);
  if (!data?.length) return fail(404, `${email} is not a member of your workspace.`);
  return NextResponse.json({ ok: true, email, role, status: data[0].status });
}
export async function DELETE(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  if (!actor.supabase) return fail(400, 'Preview mode has no team.');
  const q = new URL(req.url).searchParams;
  const leaveOwner = q.get('owner');
  if (leaveOwner) {
    if (leaveOwner === actor.id) return fail(400, 'You own this workspace, so you cannot leave it. Remove members instead.');
    const { data, error } = await actor.supabase.from('workspace_members').delete().eq('owner_id', leaveOwner).eq('member_id', actor.id).select('owner_id');
    if (error) return fail(502, error.message);
    if (!data?.length) return fail(404, 'You are not a member of that workspace.');
    return NextResponse.json({ ok: true, left: leaveOwner });
  }
  const email = (q.get('email') || '').toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail(400, 'Enter a valid email.');
  const { data, error } = await actor.supabase.from('workspace_members').delete().eq('owner_id', actor.id).eq('email', email).select('email');
  if (error) return fail(502, error.message);
  if (!data?.length) return fail(404, `${email} is not a member of your workspace.`);
  return NextResponse.json({ ok: true });
}
