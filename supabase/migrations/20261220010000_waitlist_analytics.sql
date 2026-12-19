create table if not exists public.waitlist (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (email = lower(email) and position('@' in email) > 1),
  source text not null default 'landing' check (char_length(source) <= 64),
  plan_interest text check (plan_interest in ('free','starter','pro','agency')),
  created_at timestamptz not null default now()
);
alter table public.waitlist enable row level security;
-- No anon/authenticated policies: only the service role (server API) reads/writes.
create table if not exists public.analytics_events (
  id bigint generated always as identity primary key,
  event text not null check (event in ('pageview','cta_click','waitlist_join','pricing_view','onboarding_start','onboarding_done')),
  path text not null default '/' check (char_length(path) <= 200),
  created_at timestamptz not null default now()
);
alter table public.analytics_events enable row level security;
create index if not exists analytics_events_created_idx on public.analytics_events (created_at desc);
