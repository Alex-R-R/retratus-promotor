import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { BarraPeriodo } from '../components/Periodo'
import { usePeriodo } from '../lib/periodo'
import { brl, dbError, lerValor, rpc } from '../lib/jobs'
import { supabase } from '../lib/supabase'
import { dataCurta, todayLocal } from '../lib/time'

type Tipo = 'contratante' | 'fornecedor' | 'funcionario'
type Origem = Tipo | 'promotor'
type Filtro = 'todos' | Origem

interface Linha {
  id: string
  origem: Origem
  parte: string
  descricao: string | null
  valor: number | null
  data: string
  pagoEm: string | null
}
interface Opcao { id: string; name: string }

const ORIGEM_LABEL: Record<Origem, string> = {
  contratante: 'Contratante', fornecedor: 'Fornecedor', funcionario: 'Funcionário', promotor: 'Promotor',
}
const FILTROS: { id: Filtro; label: string }[] = [
  { id: 'todos', label: 'Todos' },
  { id: 'contratante', label: 'Contratantes' },
  { id: 'fornecedor', label: 'Fornecedores' },
  { id: 'funcionario', label: 'Funcionários' },
  { id: 'promotor', label: 'Promotores' },
]
const entra = (o: Origem) => o === 'contratante'
const quando = (d: string) => dataCurta(`${d}T12:00:00-03:00`)
const vazio = { kind: 'contratante' as Tipo, parte: '', descricao: '', valor: '', data: todayLocal() }

export default function Financeiro() {
  const { profile } = useAuth()
  const dono = profile?.role === 'owner'
  const periodo = usePeriodo('mes')
  const { inicio, fim } = periodo
  const [filtro, setFiltro] = useState<Filtro>('todos')
  const [linhas, setLinhas] = useState<Linha[] | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [ocupado, setOcupado] = useState<string | null>(null)

  const [aberto, setAberto] = useState(false)
  const [form, setForm] = useState(vazio)
  const [salvando, setSalvando] = useState(false)
  const [erroForm, setErroForm] = useState<string | null>(null)
  const [novoFornecedor, setNovoFornecedor] = useState<string | null>(null)
  const [partes, setPartes] = useState<Record<Tipo, Opcao[]>>({ contratante: [], fornecedor: [], funcionario: [] })

  const carregar = useCallback(async () => {
    setErro(null)
    const [lanc, prom] = await Promise.all([
      supabase.from('finance_entries')
        .select('id,kind,description,amount,due_date,paid_at,clients(name),suppliers(name),profiles!finance_entries_profile_id_fkey(full_name)')
        .gte('due_date', inicio).lt('due_date', fim).order('due_date'),
      rpc<{ selection_id: string; job_title: string; full_name: string; work_date: string; amount: number | null; paid_at: string | null }[]>(
        'finance_promoter_payments', { p_from: inicio, p_to: fim }),
    ])
    if (lanc.error || prom.error) { setErro('Não foi possível carregar o financeiro.'); setLinhas([]); return }
    const manuais: Linha[] = (lanc.data ?? []).map(l => ({
      id: l.id, origem: l.kind, descricao: l.description, valor: Number(l.amount), data: l.due_date, pagoEm: l.paid_at,
      parte: l.clients?.name ?? l.suppliers?.name ?? l.profiles?.full_name ?? '—',
    }))
    const promotores: Linha[] = (prom.data ?? []).map(p => ({
      id: p.selection_id, origem: 'promotor', parte: p.full_name, descricao: p.job_title,
      valor: p.amount === null ? null : Number(p.amount), data: p.work_date, pagoEm: p.paid_at,
    }))
    setLinhas([...manuais, ...promotores].sort((a, b) => a.data.localeCompare(b.data) || a.parte.localeCompare(b.parte)))
  }, [inicio, fim])

  useEffect(() => { setLinhas(null); void carregar() }, [carregar])

  const carregarPartes = useCallback(async () => {
    const [c, f, p] = await Promise.all([
      supabase.from('clients').select('id,name').order('name'),
      supabase.from('suppliers').select('id,name').order('name'),
      supabase.from('profiles').select('id,full_name').eq('approved', true).order('full_name'),
    ])
    setPartes({
      contratante: c.data ?? [],
      fornecedor: f.data ?? [],
      funcionario: (p.data ?? []).map(x => ({ id: x.id, name: x.full_name || 'Sem nome' })),
    })
  }, [])

  useEffect(() => { if (aberto) void carregarPartes() }, [aberto, carregarPartes])

  const resumo = useMemo(() => {
    const ls = linhas ?? []
    const soma = (f: (l: Linha) => boolean) => ls.filter(f).reduce((t, l) => t + (l.valor ?? 0), 0)
    const recebido = soma(l => entra(l.origem) && !!l.pagoEm)
    const pago = soma(l => !entra(l.origem) && !!l.pagoEm)
    return {
      aReceber: soma(l => entra(l.origem) && !l.pagoEm),
      aPagar: soma(l => !entra(l.origem) && !l.pagoEm),
      recebido, pago, saldo: recebido - pago,
    }
  }, [linhas])

  const visiveis = (linhas ?? []).filter(l => filtro === 'todos' || l.origem === filtro)

  async function salvar(e: FormEvent) {
    e.preventDefault()
    const valor = lerValor(form.valor)
    if (!form.parte && novoFornecedor === null) return setErroForm(`Escolha o ${ORIGEM_LABEL[form.kind].toLowerCase()}.`)
    if (novoFornecedor !== null && novoFornecedor.trim().length < 2) return setErroForm('Informe o nome do fornecedor.')
    if (valor === null || valor <= 0) return setErroForm('Informe um valor maior que zero.')
    if (!form.data) return setErroForm('Informe a data.')
    setSalvando(true); setErroForm(null)
    let parte = form.parte
    if (form.kind === 'fornecedor' && novoFornecedor !== null) {
      const { data, error } = await supabase.from('suppliers').insert({ name: novoFornecedor.trim() }).select('id').single()
      if (error) { setSalvando(false); return setErroForm(dbError(error, 'Não foi possível cadastrar o fornecedor.')) }
      parte = data.id
    }
    const { error } = await supabase.from('finance_entries').insert({
      kind: form.kind,
      client_id: form.kind === 'contratante' ? parte : null,
      supplier_id: form.kind === 'fornecedor' ? parte : null,
      profile_id: form.kind === 'funcionario' ? parte : null, amount: valor, due_date: form.data, description: form.descricao.trim() || null,
    })
    setSalvando(false)
    if (error) return setErroForm(dbError(error, 'Não foi possível salvar o lançamento.'))
    setAberto(false); setForm(vazio); setNovoFornecedor(null)
    void carregar()
  }

  async function marcar(l: Linha, pago: boolean) {
    setOcupado(l.id); setErro(null)
    const { error } = l.origem === 'promotor'
      ? await rpc('set_paid', { p_selection_ids: [l.id], p_paid: pago })
      : await supabase.from('finance_entries').update({ paid_at: pago ? new Date().toISOString() : null }).eq('id', l.id)
    setOcupado(null)
    if (error) return setErro(dbError(error, 'Não foi possível atualizar o lançamento.'))
    void carregar()
  }

  async function apagar(l: Linha) {
    if (!confirm(`Apagar o lançamento de ${l.parte} (${brl(l.valor)})?`)) return
    setOcupado(l.id); setErro(null)
    const { error } = await supabase.from('finance_entries').delete().eq('id', l.id)
    setOcupado(null)
    if (error) return setErro(dbError(error, 'Não foi possível apagar o lançamento.'))
    void carregar()
  }

  return (
    <>
      <div className="cabecalho">
        <div>
          <h1 className="titulo">Financeiro</h1>
        </div>
        {!aberto && <button className="btn" onClick={() => { setAberto(true); setErroForm(null) }}>Novo lançamento</button>}
      </div>

      {aberto && (
        <form className="grupo form-contratante" onSubmit={salvar} noValidate>
          <div className="duas-colunas">
            <div className="campo">
              <label htmlFor="f-tipo">Tipo</label>
              <select id="f-tipo" value={form.kind} onChange={e => { setForm({ ...form, kind: e.target.value as Tipo, parte: '' }); setNovoFornecedor(null) }}>
                <option value="contratante">Entrada de contratante</option>
                <option value="fornecedor">Saída para fornecedor</option>
                <option value="funcionario">Saída para funcionário</option>
              </select>
            </div>
            <div className="campo">
              <label htmlFor="f-parte">{ORIGEM_LABEL[form.kind]}</label>
              {novoFornecedor === null ? (
                <select id="f-parte" value={form.parte} onChange={e => {
                  if (e.target.value === '__novo') { setNovoFornecedor(''); setForm({ ...form, parte: '' }) }
                  else setForm({ ...form, parte: e.target.value })
                }}>
                  <option value="">Escolha</option>
                  {partes[form.kind].map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
                  {form.kind === 'fornecedor' && <option value="__novo">+ Cadastrar fornecedor</option>}
                </select>
              ) : (
                <input id="f-parte" autoFocus value={novoFornecedor} placeholder="Nome do fornecedor"
                  onChange={e => setNovoFornecedor(e.target.value)} />
              )}
            </div>
            <div className="campo">
              <label htmlFor="f-valor">Valor (R$)</label>
              <input id="f-valor" inputMode="decimal" value={form.valor} placeholder="0,00" onChange={e => setForm({ ...form, valor: e.target.value })} />
            </div>
            <div className="campo">
              <label htmlFor="f-data">Vencimento</label>
              <input id="f-data" type="date" value={form.data} onChange={e => setForm({ ...form, data: e.target.value })} />
            </div>
          </div>
          <div className="campo">
            <label htmlFor="f-desc">Descrição</label>
            <input id="f-desc" maxLength={200} value={form.descricao} placeholder="Ex.: Totem na Feira do Livro, aluguel de gerador" onChange={e => setForm({ ...form, descricao: e.target.value })} />
          </div>
          {erroForm && <p className="erro" role="alert">{erroForm}</p>}
          <div className="acoes">
            <button className="btn" disabled={salvando}>{salvando ? 'Salvando…' : 'Salvar lançamento'}</button>
            <button type="button" className="btn-texto" onClick={() => { setAberto(false); setForm(vazio); setNovoFornecedor(null) }}>Cancelar</button>
          </div>
        </form>
      )}

      <BarraPeriodo periodo={periodo} />

      {linhas && !erro && (
        <dl className="resumo-valores">
          <div><dt>A receber</dt><dd>{brl(resumo.aReceber)}</dd></div>
          <div><dt>A pagar</dt><dd>{brl(resumo.aPagar)}</dd></div>
          <div><dt>Recebido</dt><dd>{brl(resumo.recebido)}</dd></div>
          <div><dt>Pago</dt><dd>{brl(resumo.pago)}</dd></div>
          <div className={resumo.saldo < 0 ? 'pendente' : ''}><dt>Saldo do período</dt><dd>{brl(resumo.saldo)}</dd></div>
        </dl>
      )}

      <div className="abas" role="group" aria-label="Filtrar lançamentos">
        {FILTROS.map(f => (
          <button key={f.id} aria-pressed={filtro === f.id} onClick={() => setFiltro(f.id)}>
            {f.label}{linhas && <span className="aba-n">{(linhas ?? []).filter(l => f.id === 'todos' || l.origem === f.id).length}</span>}
          </button>
        ))}
      </div>

      {erro && <p className="erro" role="alert">{erro}</p>}
      {linhas === null && !erro && <p className="subtitulo">Carregando financeiro…</p>}
      {linhas && !erro && visiveis.length === 0 && (
        <div className="vazio" style={{ marginTop: 16 }}><strong>Nenhum lançamento neste período.</strong></div>
      )}

      {visiveis.length > 0 && (
        <ul className="lista">
          {visiveis.map(l => (
            <li key={`${l.origem}:${l.id}`}>
              <div>
                <div className="nome">{l.parte}</div>
                <div className="meta">
                  <span>{ORIGEM_LABEL[l.origem]}</span>
                  <span>{quando(l.data)}</span>
                  {l.descricao && <span>{l.descricao}</span>}
                  {l.pagoEm && <span>{entra(l.origem) ? 'Recebido' : 'Pago'} em {dataCurta(l.pagoEm)}</span>}
                </div>
              </div>
              <div className="acoes">
                <strong>{l.valor === null ? 'Sem valor' : `${entra(l.origem) ? '+' : '−'} ${brl(l.valor)}`}</strong>
                {l.origem === 'promotor' && !dono
                  ? null
                  : l.pagoEm
                    ? <button className="btn btn-linha" disabled={ocupado === l.id} onClick={() => void marcar(l, false)}>Desfazer</button>
                    : <button className="btn" disabled={ocupado === l.id || l.valor === null} onClick={() => void marcar(l, true)}>{entra(l.origem) ? 'Marcar recebido' : 'Marcar pago'}</button>}
                {dono && l.origem !== 'promotor' && (
                  <button className="btn-texto" disabled={ocupado === l.id} onClick={() => void apagar(l)}>Apagar</button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
