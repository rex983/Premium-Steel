-- Security review 2026-12-28. Rerun-safe.
--
-- The first migration gave the "authenticated" role a read-all policy on
-- every PSB table (customers, quotes, audit log, price data …). The app only
-- ever reads through its service-role client, which bypasses RLS, and does
-- its own office / own-quotes scoping in code. Any Supabase-auth JWT for this
-- project would have skipped that scoping and read everything. Drop the
-- policies and the table grants so the service role is the only way in.
drop policy if exists "auth_read_regions" on public.psb_regions;
drop policy if exists "auth_read_state_defaults" on public.psb_state_defaults;
drop policy if exists "auth_read_uploads" on public.psb_uploads;
drop policy if exists "auth_read_pricing_data" on public.psb_pricing_data;
drop policy if exists "auth_read_customers" on public.psb_customers;
drop policy if exists "auth_read_quotes" on public.psb_quotes;
drop policy if exists "auth_read_audit_log" on public.psb_audit_log;
drop policy if exists "auth_read_config" on public.psb_config;

alter table public.psb_regions enable row level security;
alter table public.psb_state_defaults enable row level security;
alter table public.psb_uploads enable row level security;
alter table public.psb_pricing_data enable row level security;
alter table public.psb_customers enable row level security;
alter table public.psb_quotes enable row level security;
alter table public.psb_audit_log enable row level security;
alter table public.psb_config enable row level security;
alter table public.psb_quote_sequence enable row level security;

revoke all on table public.psb_regions, public.psb_state_defaults, public.psb_uploads,
  public.psb_pricing_data, public.psb_customers, public.psb_quotes, public.psb_audit_log,
  public.psb_config, public.psb_quote_sequence from public, anon, authenticated;

-- Supabase grants EXECUTE on public functions to anon and authenticated
-- directly, so "revoke ... from public" alone does not close an RPC.
revoke all on function public.next_psb_quote_number() from public, anon, authenticated;
grant execute on function public.next_psb_quote_number() to service_role;
alter function public.next_psb_quote_number() set search_path = public;

revoke all on function public.update_psb_updated_at() from public, anon, authenticated;
alter function public.update_psb_updated_at() set search_path = public;
