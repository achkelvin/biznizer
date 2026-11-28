-- A small stand-in for what a Supabase project already has before any app migration runs:
-- the API roles, the auth schema with auth.users and auth.uid(), and Supabase's default grants.
-- Only for testing the migrations on a plain Postgres (run.mjs runs it first); never run it
-- against a real Supabase project, which already has all of this.

create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;

create schema auth;
grant usage on schema auth to anon, authenticated, service_role;

create table auth.users (
  id uuid primary key,
  email text,
  created_at timestamptz not null default now()
);

-- Same as Supabase: the signed-in user's id from the request's JWT claims.
create or replace function auth.uid() returns uuid
language sql stable
as $$
  select nullif(coalesce(current_setting('request.jwt.claim.sub', true), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')), '')::uuid
$$;

create or replace function auth.role() returns text
language sql stable
as $$
  select nullif(coalesce(current_setting('request.jwt.claim.role', true), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')), '')::text
$$;

grant execute on function auth.uid(), auth.role() to anon, authenticated, service_role;

-- Supabase grants the API roles access to everything in public; row level security then decides.
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
