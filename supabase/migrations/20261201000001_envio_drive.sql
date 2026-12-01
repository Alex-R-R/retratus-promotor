-- Envio de fotos e vídeos pelo app para o Google Drive da empresa.
-- A função drive-upload (service_role) cria as pastas e registra cada arquivo em media_items.

-- Pastas já criadas no Drive. Chave: 'raiz' ou '<job_id>:<promoter_id>'.
create table public.drive_folders (
  key text primary key,
  folder_id text not null,
  created_at timestamptz not null default now()
);
alter table public.drive_folders enable row level security;
revoke all on public.drive_folders from public, anon, authenticated, service_role;

-- Só o necessário para a função drive-upload.
grant select, insert on public.drive_folders to service_role;
grant select (id, title, status) on public.jobs to service_role;
grant select (job_id, promoter_id) on public.selections to service_role;
grant select (job_id, starts_at) on public.job_days to service_role;
grant select (id, full_name) on public.profiles to service_role;
grant insert on public.media_items to service_role;

-- Sem usuário logado (service_role), o autor vem do próprio registro.
create or replace function retratus_private.guard_media_item() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  job_status public.job_status;
  previous_id uuid;
begin
  if tg_op = 'UPDATE' then
    previous_id := old.id;
    -- Preserva o ON DELETE SET NULL da referência ao perfil.
    if pg_trigger_depth() > 1 and old.added_by is not null and new.added_by is null
       and new.job_id = old.job_id and new.id = old.id
       and new.title = old.title and new.kind = old.kind and new.url = old.url
       and new.created_at = old.created_at
       and not exists (select 1 from public.profiles p where p.id = old.added_by) then
      return new;
    end if;

    if new.job_id is distinct from old.job_id or new.added_by is distinct from old.added_by then
      raise check_violation using message = 'O trabalho e o autor da mídia não podem ser alterados.';
    end if;
  elsif auth.uid() is not null then
    new.added_by := auth.uid();
  end if;

  if current_setting('role') = 'authenticated' and not public.is_staff() then
    raise insufficient_privilege;
  end if;

  if new.url is null or char_length(new.url) > 2000
     or new.url !~ '^https://(drive|docs)\.google\.com/[^[:space:]]+$' then
    raise check_violation using message = 'Use um link do Google Drive.';
  end if;
  if new.title is null or btrim(new.title) <> new.title
     or char_length(new.title) not between 1 and 120 then
    raise check_violation using message = 'Use um título de 1 a 120 caracteres, sem espaços nas pontas.';
  end if;

  -- Serializa as escritas de mídia do mesmo trabalho antes da consulta de duplicidade.
  perform pg_advisory_xact_lock(hashtextextended('retratus.media_items:' || new.job_id::text, 0));
  select j.status into job_status from public.jobs j where j.id = new.job_id for share;
  if job_status is null or job_status not in ('publicado', 'realizado') then
    raise check_violation using message = 'Mídias só entram em trabalhos publicados ou realizados.';
  end if;

  if exists (
    select 1 from public.media_items m
    where m.job_id = new.job_id and m.url = new.url
      and m.id is distinct from previous_id
  ) then
    raise unique_violation using message = 'Este link já está neste trabalho.';
  end if;
  return new;
end;
$$;
revoke execute on function retratus_private.guard_media_item() from public, anon, authenticated, service_role;

-- Promotor lê só o que ele mesmo enviou.
create policy media_items_own_read on public.media_items for select to authenticated
using (added_by = (select auth.uid()));
