begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(9);

-- Usuários do seed: 0001 dono, 0002 gestão, 0003 mídia, 0004 promotor.
insert into jobs (id, type, title, status) values ('fb000000-0000-0000-0000-000000000001', 'evento', 'Trabalho futuro', 'rascunho');
insert into job_days (job_id, starts_at, ends_at) values ('fb000000-0000-0000-0000-000000000001', '2099-05-01 18:00-03', '2099-05-01 22:00-03');
insert into job_slots (job_id, equipment, capacity) values ('fb000000-0000-0000-0000-000000000001', 'Totem', 1);
insert into selections (job_id, equipment, promoter_id) values ('fb000000-0000-0000-0000-000000000001', 'Totem', '10000000-0000-0000-0000-000000000004');

set local role authenticated;
set local "request.jwt.claims" = '{"sub":"10000000-0000-0000-0000-000000000002","role":"authenticated"}';
select throws_ok($$select set_person_status('10000000-0000-0000-0000-000000000001', 'suspender')$$,
  '42501', null, 'Conta de dono não é suspensa');
select throws_ok($$select set_person_status('10000000-0000-0000-0000-000000000004', 'excluir')$$,
  '42501', null, 'Gestão não exclui');
select lives_ok($$select set_person_status('10000000-0000-0000-0000-000000000004', 'suspender')$$,
  'Gestão suspende');
select throws_ok($$select set_person_status('10000000-0000-0000-0000-000000000004', 'reativar')$$,
  '42501', null, 'Gestão não reativa');
delete from jobs where id = 'fb000000-0000-0000-0000-000000000001';
select isnt_empty($$select 1 from jobs where id = 'fb000000-0000-0000-0000-000000000001'$$, 'Gestão não apaga trabalho');

set local "request.jwt.claims" = '{"sub":"10000000-0000-0000-0000-000000000001","role":"authenticated"}';
select lives_ok($$select set_person_status('10000000-0000-0000-0000-000000000004', 'excluir')$$, 'Dono exclui');
select is_empty($$select 1 from selections where promoter_id = '10000000-0000-0000-0000-000000000004'$$,
  'Excluído sai das escalas futuras');
select results_eq($$select approved, suspended_at is null, removed_at is not null from profiles where id = '10000000-0000-0000-0000-000000000004'$$,
  $$values (false, true, true)$$, 'Excluído fica na lista de excluídos, sem acesso');
delete from jobs where id = 'fb000000-0000-0000-0000-000000000001';
select is_empty($$select 1 from jobs where id = 'fb000000-0000-0000-0000-000000000001'$$, 'Dono apaga trabalho');

select * from finish();
rollback;
