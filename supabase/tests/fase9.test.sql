begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(6);

-- Usuários do seed: 0002 gestão, 0004 promotor.
insert into jobs (id, type, title, status) values ('f9000000-0000-0000-0001-000000000001', 'acao', 'Envio pelo app', 'rascunho');
insert into job_days (job_id, starts_at, ends_at) values ('f9000000-0000-0000-0001-000000000001', '2099-09-01 18:00-03', '2099-09-01 22:00-03');
update jobs set status = 'publicado' where id = 'f9000000-0000-0000-0001-000000000001';

-- A função drive-upload grava como service_role, informando o autor.
set local role service_role;
select lives_ok($$insert into media_items (job_id, url, title, kind, added_by) values
  ('f9000000-0000-0000-0001-000000000001', 'https://drive.google.com/file/d/promotor1/view', 'foto1.jpg', 'foto', '10000000-0000-0000-0000-000000000004'),
  ('f9000000-0000-0000-0001-000000000001', 'https://drive.google.com/file/d/gestao1/view', 'outra.jpg', 'foto', '10000000-0000-0000-0000-000000000002')$$,
  'Função grava o arquivo com o autor informado');
select is_empty($$select 1 from drive_folders where false$$, 'Função lê a tabela de pastas');
select lives_ok($$select j.title, j.status, s.promoter_id, d.starts_at, p.full_name
  from jobs j, selections s, job_days d, profiles p limit 1$$, 'Função lê o que precisa');
reset role;
select is((select added_by::text from media_items where title = 'foto1.jpg'),
  '10000000-0000-0000-0000-000000000004', 'Autor não é apagado sem usuário logado');

-- Promotor vê só o que enviou e não grava direto.
set local role authenticated;
set local "request.jwt.claims" = '{"sub":"10000000-0000-0000-0000-000000000004","role":"authenticated"}';
select results_eq($$select title from media_items where job_id = 'f9000000-0000-0000-0001-000000000001'$$,
  array['foto1.jpg'], 'Promotor lê só o próprio envio');
select throws_ok($$insert into media_items (job_id, url, title, kind)
  values ('f9000000-0000-0000-0001-000000000001', 'https://drive.google.com/file/d/x/view', 'x', 'foto')$$,
  '42501', null, 'Promotor não grava direto');

select * from finish();
rollback;
