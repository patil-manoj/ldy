-- Wash Nest payment-status compatibility migration.
-- Run once in Supabase SQL Editor when billing_backend_migration.sql
-- was already applied but the dashboard reports that payments.status is missing.
-- Existing payment rows are preserved and treated as captured.

begin;

alter table public.payments
  add column if not exists status text;

update public.payments
set status = 'captured'
where status is null;

alter table public.payments
  alter column status set default 'captured',
  alter column status set not null;

do $payment_status_check$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'payments_status_check'
      and conrelid = 'public.payments'::regclass
  ) then
    alter table public.payments
      add constraint payments_status_check check (status in ('captured', 'voided'));
  end if;
end;
$payment_status_check$;

create index if not exists payments_status_received_idx
  on public.payments(status, received_at desc);

-- Refresh PostgREST's schema cache so the new column is visible immediately.
notify pgrst, 'reload schema';

commit;
