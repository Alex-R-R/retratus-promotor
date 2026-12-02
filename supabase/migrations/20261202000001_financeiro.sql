-- Financeiro: entradas de contratantes e saídas para fornecedores e funcionários.
-- Pagamentos de promotores continuam em payments (tela Valores) e aparecem aqui só para leitura.
-- Donos e gestão veem e lançam; só donos apagam.

create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (name = btrim(name) and char_length(name) between 1 and 120),
  created_at timestamptz not null default now()
);

create type public.finance_kind as enum ('contratante', 'fornecedor', 'funcionario');

create table public.finance_entries (
  id uuid primary key default gen_random_uuid(),
  kind public.finance_kind not null,
  client_id uuid references public.clients on delete restrict,
  supplier_id uuid references public.suppliers on delete restrict,
  profile_id uuid references public.profiles on delete restrict,
  job_id uuid references public.jobs on delete set null,
  description text check (description is null or char_length(description) between 1 and 200),
  amount numeric(12, 2) not null check (amount > 0),
  due_date date not null,
  paid_at timestamptz,
  created_by uuid references public.profiles on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  -- Cada tipo aponta só para a sua parte: contratante, fornecedor ou pessoa da equipe.
  check ((kind = 'contratante') = (client_id is not null)
     and (kind = 'fornecedor') = (supplier_id is not null)
     and (kind = 'funcionario') = (profile_id is not null))
);
create index finance_entries_due_date on public.finance_entries (due_date);

alter table public.suppliers enable row level security;
alter table public.finance_entries enable row level security;
revoke all on public.suppliers, public.finance_entries from public, anon, authenticated;
grant select, insert, update, delete on public.suppliers, public.finance_entries to authenticated;

create policy suppliers_read on public.suppliers for select to authenticated
using ((select public.current_role()) in ('owner', 'manager'));
create policy suppliers_write on public.suppliers for insert to authenticated
with check ((select public.current_role()) in ('owner', 'manager'));
create policy suppliers_update on public.suppliers for update to authenticated
using ((select public.current_role()) in ('owner', 'manager'))
with check ((select public.current_role()) in ('owner', 'manager'));
create policy suppliers_delete on public.suppliers for delete to authenticated
using ((select public.current_role()) = 'owner');

create policy finance_read on public.finance_entries for select to authenticated
using ((select public.current_role()) in ('owner', 'manager'));
create policy finance_insert on public.finance_entries for insert to authenticated
with check ((select public.current_role()) in ('owner', 'manager'));
create policy finance_update on public.finance_entries for update to authenticated
using ((select public.current_role()) in ('owner', 'manager'))
with check ((select public.current_role()) in ('owner', 'manager'));
create policy finance_delete on public.finance_entries for delete to authenticated
using ((select public.current_role()) = 'owner');

-- Pagamentos de promotores no período, para donos e gestão (só leitura).
create function public.finance_promoter_payments(p_from date, p_to date)
returns table (selection_id uuid, job_title text, full_name text, work_date date, amount numeric, paid_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if public.current_role() is distinct from 'owner' and public.current_role() is distinct from 'manager' then
    raise insufficient_privilege;
  end if;

  return query
  select s.id, j.title, p.full_name, (min(d.starts_at) at time zone 'America/Belem')::date, pay.amount, pay.paid_at
  from public.selections s
  join public.jobs j on j.id = s.job_id
  join public.profiles p on p.id = s.promoter_id
  join public.selection_days sd on sd.selection_id = s.id
  join public.job_days d on d.id = sd.job_day_id
  left join public.payments pay on pay.selection_id = s.id
  where j.status <> 'cancelado'
  group by s.id, j.title, p.full_name, pay.amount, pay.paid_at
  having (min(d.starts_at) at time zone 'America/Belem')::date >= p_from
     and (min(d.starts_at) at time zone 'America/Belem')::date < p_to
  order by 4, 3;
end;
$$;
revoke execute on function public.finance_promoter_payments(date, date) from public, anon;
grant execute on function public.finance_promoter_payments(date, date) to authenticated;
