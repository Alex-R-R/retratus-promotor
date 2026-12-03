-- Suspensão e exclusão de pessoas, e exclusão de trabalhos.
-- Suspenso e excluído perdem o acesso (approved = false) mas não voltam para "aguardando aprovação".
-- Gestão só suspende; dono suspende, exclui e reativa. Conta de dono não é suspensa nem excluída.

alter table public.profiles
  add column suspended_at timestamptz,
  add column removed_at timestamptz;

create function public.set_person_status(p_id uuid, p_action text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  quem public.user_role := public.current_role();
  alvo public.profiles%rowtype;
begin
  select * into alvo from public.profiles where id = p_id for update;
  if not found then
    raise no_data_found using message = 'Pessoa não encontrada.';
  end if;
  if p_id = auth.uid() then
    raise insufficient_privilege using message = 'Você não pode mudar o próprio acesso.';
  end if;
  if alvo.role = 'owner' then
    raise insufficient_privilege using message = 'Conta de dono não pode ser suspensa nem excluída.';
  end if;

  if p_action = 'suspender' then
    if quem is distinct from 'owner' and quem is distinct from 'manager' then raise insufficient_privilege; end if;
    if not alvo.approved then
      raise check_violation using message = 'Só dá para suspender quem está com acesso.';
    end if;
    update public.profiles set approved = false, suspended_at = now(), removed_at = null where id = p_id;

  elsif p_action = 'reativar' then
    if quem is distinct from 'owner' then raise insufficient_privilege; end if;
    update public.profiles set approved = true, suspended_at = null, removed_at = null where id = p_id;

  elsif p_action = 'excluir' then
    if quem is distinct from 'owner' then raise insufficient_privilege; end if;
    update public.profiles set approved = false, removed_at = now(), suspended_at = null where id = p_id;
    -- Sai das vagas e escalas de trabalhos que ainda não começaram; o histórico fica.
    delete from public.applications a where a.promoter_id = p_id
      and (select min(d.starts_at) from public.job_days d where d.job_id = a.job_id) > now();
    delete from public.selections s where s.promoter_id = p_id
      and (select min(d.starts_at) from public.job_days d where d.job_id = s.job_id) > now();

  else
    raise invalid_parameter_value using message = 'Ação inválida.';
  end if;
end;
$$;
revoke execute on function public.set_person_status(uuid, text) from public, anon;
grant execute on function public.set_person_status(uuid, text) to authenticated;

-- Só o dono apaga trabalhos; a gestão continua criando e editando.
drop policy jobs_manage on public.jobs;
create policy jobs_manage_read on public.jobs for select to authenticated
using ((select public.current_role()) in ('owner', 'manager'));
create policy jobs_manage_insert on public.jobs for insert to authenticated
with check ((select public.current_role()) in ('owner', 'manager'));
create policy jobs_manage_update on public.jobs for update to authenticated
using ((select public.current_role()) in ('owner', 'manager'))
with check ((select public.current_role()) in ('owner', 'manager'));
create policy jobs_owner_delete on public.jobs for delete to authenticated
using ((select public.current_role()) = 'owner');
