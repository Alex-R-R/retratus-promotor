import { useCallback, useEffect, useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { formatDate, formatPhone } from '../lib/format'
import { dbError, rpc } from '../lib/jobs'
import { ROLE_LABEL, type Profile, type UserRole } from '../lib/types'

type Aba = 'pendentes' | 'ativos' | 'suspensos' | 'excluidos'
type Acao = 'suspender' | 'reativar' | 'excluir'

const situacao = (p: Profile): Aba =>
  p.removed_at ? 'excluidos' : p.suspended_at ? 'suspensos' : p.approved ? 'ativos' : 'pendentes'

const ABAS: { id: Aba; label: string; vazio: string }[] = [
  { id: 'pendentes', label: 'Aguardando aprovação', vazio: 'Nenhum cadastro esperando.' },
  { id: 'ativos', label: 'Equipe ativa', vazio: 'Ninguém aprovado ainda.' },
  { id: 'suspensos', label: 'Suspensos', vazio: 'Ninguém suspenso.' },
  { id: 'excluidos', label: 'Excluídos', vazio: 'Ninguém excluído.' },
]

const PERGUNTA: Record<Acao, (nome: string) => string> = {
  suspender: n => `Suspender o acesso de ${n}?`,
  reativar: n => `Reativar o acesso de ${n}?`,
  excluir: n => `Excluir ${n}? A pessoa perde o acesso e sai das escalas de trabalhos que ainda não começaram.`,
}

export default function Equipe() {
  const { profile: eu } = useAuth()
  const dono = eu?.role === 'owner'
  const [pessoas, setPessoas] = useState<Profile[] | null>(null)
  const [aba, setAba] = useState<Aba>('pendentes')
  const [erro, setErro] = useState<string | null>(null)
  const [salvando, setSalvando] = useState<string | null>(null)

  const carregar = useCallback(async () => {
    const { data, error } = await supabase.from('profiles').select('*').order('full_name')
    if (error) setErro('Não foi possível carregar a equipe.')
    setPessoas((data as Profile[]) ?? [])
  }, [])

  useEffect(() => { void carregar() }, [carregar])

  const por = (a: Aba) => pessoas?.filter(p => situacao(p) === a) ?? []
  const pendentes = por('pendentes')
  useEffect(() => { if (pessoas && pendentes.length === 0) setAba(a => a === 'pendentes' ? 'ativos' : a) }, [pessoas, pendentes.length])

  async function alterar(p: Profile, mudanca: Partial<Pick<Profile, 'approved' | 'role'>>, mensagemErro: string) {
    setSalvando(p.id); setErro(null)
    const { error } = await supabase.from('profiles').update(mudanca).eq('id', p.id)
    setSalvando(null)
    if (error) return setErro(mensagemErro)
    setPessoas(ps => ps?.map(x => x.id === p.id ? { ...x, ...mudanca } : x) ?? null)
  }

  async function mudarAcesso(p: Profile, acao: Acao) {
    if (!confirm(PERGUNTA[acao](p.full_name || 'esta pessoa'))) return
    setSalvando(p.id); setErro(null)
    const { error } = await rpc('set_person_status', { p_id: p.id, p_action: acao })
    setSalvando(null)
    if (error) return setErro(dbError(error, 'Não foi possível mudar o acesso.'))
    void carregar()
  }

  const lista = por(aba)
  const vazio = ABAS.find(a => a.id === aba)!.vazio

  return (
    <>
      <div className="cabecalho">
        <div>
          <h1 className="titulo">Equipe</h1>
        </div>
      </div>

      <div className="abas" role="group" aria-label="Cadastros">
        {ABAS.map(a => (
          <button key={a.id} aria-pressed={aba === a.id} onClick={() => setAba(a.id)}>{a.label} ({por(a.id).length})</button>
        ))}
      </div>

      {erro && <p className="erro" role="alert">{erro}</p>}
      {pessoas === null && <p className="subtitulo">Carregando equipe…</p>}
      {pessoas && lista.length === 0 && (
        <div className="vazio" style={{ marginTop: 16 }}><strong>{vazio}</strong></div>
      )}

      {lista.length > 0 && (
        <ul className="lista">
          {lista.map(p => {
            const protegido = p.role === 'owner' || p.id === eu?.id
            const ocupado = salvando === p.id
            return (
              <li key={p.id}>
                <div>
                  <div className="nome">{p.full_name}</div>
                  <div className="meta">
                    {p.phone && <span>{formatPhone(p.phone)}</span>}
                    {p.email && <span>{p.email}</span>}
                    {aba === 'pendentes' && <span>Cadastrado em {formatDate(p.created_at)}</span>}
                    {aba === 'ativos' && <span>{ROLE_LABEL[p.role]}</span>}
                    {aba === 'suspensos' && <span>Suspenso em {formatDate(p.suspended_at!)}</span>}
                    {aba === 'excluidos' && <span>Excluído em {formatDate(p.removed_at!)}</span>}
                  </div>
                </div>
                {!protegido && (dono || aba === 'ativos') && (
                  <div className="acoes">
                    {dono && aba === 'ativos' && (
                      <select aria-label={`Perfil de ${p.full_name}`} value={p.role} disabled={ocupado}
                        onChange={e => void alterar(p, { role: e.target.value as UserRole }, 'Não foi possível mudar o perfil.')}>
                        {(Object.keys(ROLE_LABEL) as UserRole[]).map(r => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                      </select>
                    )}
                    {dono && aba === 'pendentes' && (
                      <button className="btn" disabled={ocupado} onClick={() => void alterar(p, { approved: true }, 'Não foi possível aprovar o cadastro.')}>Aprovar cadastro</button>
                    )}
                    {aba === 'ativos' && (
                      <button className="btn btn-linha" disabled={ocupado} onClick={() => void mudarAcesso(p, 'suspender')}>Suspender</button>
                    )}
                    {dono && (aba === 'suspensos' || aba === 'excluidos') && (
                      <button className="btn" disabled={ocupado} onClick={() => void mudarAcesso(p, 'reativar')}>Reativar</button>
                    )}
                    {dono && aba !== 'excluidos' && (
                      <button className="btn-texto" disabled={ocupado} onClick={() => void mudarAcesso(p, 'excluir')}>Excluir</button>
                    )}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </>
  )
}
