begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(8);

-- Usuários do seed: 0001 dono, 0002 gestão, 0003 mídia, 0004 promotor.
insert into clients (id, name) values ('fa000000-0000-0000-0000-000000000001', 'Contratante financeiro');
insert into suppliers (id, name) values ('fa000000-0000-0000-0000-000000000002', 'Fornecedor financeiro');

set local role authenticated;
set local "request.jwt.claims" = '{"sub":"10000000-0000-0000-0000-000000000002","role":"authenticated"}';
select lives_ok($$insert into finance_entries (id, kind, client_id, amount, due_date)
  values ('fa000000-0000-0000-0000-000000000010', 'contratante', 'fa000000-0000-0000-0000-000000000001', 1500, '2099-01-10')$$,
  'Gestão lança entrada de contratante');
select lives_ok($$insert into finance_entries (kind, supplier_id, amount, due_date)
  values ('fornecedor', 'fa000000-0000-0000-0000-000000000002', 300, '2099-01-12')$$,
  'Gestão lança saída de fornecedor');
select throws_ok($$insert into finance_entries (kind, supplier_id, amount, due_date)
  values ('contratante', 'fa000000-0000-0000-0000-000000000002', 10, '2099-01-12')$$,
  '23514', null, 'Tipo e parte precisam combinar');
select lives_ok($$update finance_entries set paid_at = now() where id = 'fa000000-0000-0000-0000-000000000010'$$,
  'Gestão marca como recebido');
delete from finance_entries where id = 'fa000000-0000-0000-0000-000000000010';
select isnt_empty($$select 1 from finance_entries where id = 'fa000000-0000-0000-0000-000000000010'$$,
  'Gestão não apaga lançamento');

set local "request.jwt.claims" = '{"sub":"10000000-0000-0000-0000-000000000004","role":"authenticated"}';
select is_empty($$select 1 from finance_entries$$, 'Promotor não vê o financeiro');
select throws_ok($$select * from finance_promoter_payments('2099-01-01', '2099-02-01')$$,
  '42501', null, 'Promotor não vê pagamentos');

set local "request.jwt.claims" = '{"sub":"10000000-0000-0000-0000-000000000001","role":"authenticated"}';
delete from finance_entries where id = 'fa000000-0000-0000-0000-000000000010';
select is_empty($$select 1 from finance_entries where id = 'fa000000-0000-0000-0000-000000000010'$$,
  'Dono apaga lançamento');

select * from finish();
rollback;
