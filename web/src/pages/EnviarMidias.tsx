import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { MIDIA_LABEL, TIPO_LABEL, type JobType, type MediaKind } from '../lib/jobs'
import { dataCurta, dataHora, diaSemana, faixa } from '../lib/time'

interface Job { id: string; type: JobType; title: string; status: string; location: string | null; city: string | null }
interface Dia { id: string; starts_at: string; ends_at: string }
interface Enviado { id: string; title: string; kind: MediaKind; created_at: string }
interface Fila { nome: string; progresso: number; estado: 'esperando' | 'enviando' | 'ok' | 'erro'; erro?: string }

/** Chama a função drive-upload; erros chegam como { error }. */
async function drive(corpo: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke('drive-upload', { body: corpo })
  if (error) {
    const msg = await (error as { context?: Response }).context?.json?.().catch(() => null)
    throw new Error(msg?.error ?? 'Sem conexão com o servidor. Tente de novo.')
  }
  return data as { url?: string }
}

/** Manda o arquivo direto para o Google; devolve o id do arquivo no Drive. */
function subir(url: string, arquivo: File, progresso: (p: number) => void) {
  return new Promise<string>((ok, falha) => {
    const x = new XMLHttpRequest()
    x.open('PUT', url)
    x.upload.onprogress = e => { if (e.lengthComputable) progresso(e.loaded / e.total) }
    x.onload = () => {
      try { if (x.status < 300) return ok(JSON.parse(x.responseText).id) } catch { /* resposta inesperada */ }
      falha(new Error('O Drive não confirmou o arquivo.'))
    }
    x.onerror = () => falha(new Error('A conexão caiu durante o envio.'))
    x.send(arquivo)
  })
}

/** Promotor escalado envia fotos e vídeos do trabalho para o Drive da Retratus. */
export default function EnviarMidias() {
  const { id } = useParams() as { id: string }
  const { profile } = useAuth()
  const [job, setJob] = useState<Job | null>(null)
  const [dias, setDias] = useState<Dia[]>([])
  const [enviados, setEnviados] = useState<Enviado[] | null>(null)
  const [fila, setFila] = useState<Fila[]>([])
  const [erro, setErro] = useState<string | null>(null)
  const enviando = fila.some(f => f.estado === 'enviando' || f.estado === 'esperando')
  const entrada = useRef<HTMLInputElement>(null)

  const carregarEnviados = useCallback(async () => {
    if (!profile) return
    const { data } = await supabase.from('media_items').select('id,title,kind,created_at')
      .eq('job_id', id).eq('added_by', profile.id).order('created_at', { ascending: false })
    setEnviados((data ?? []) as Enviado[])
  }, [id, profile])

  useEffect(() => {
    Promise.all([
      supabase.from('jobs').select('id,type,title,status,location,city').eq('id', id).single(),
      supabase.from('job_days').select('id,starts_at,ends_at').eq('job_id', id).order('starts_at'),
    ]).then(([j, d]) => {
      if (j.error || !j.data) { setErro('Trabalho não encontrado ou sem acesso.'); return }
      setJob(j.data as Job); setDias(d.data ?? [])
    })
    void carregarEnviados()
  }, [id, carregarEnviados])

  async function enviar(arquivos: File[]) {
    setErro(null)
    const inicio = fila.length
    setFila(f => [...f, ...arquivos.map(a => ({ nome: a.name, progresso: 0, estado: 'esperando' as const }))])
    const muda = (i: number, m: Partial<Fila>) => setFila(f => f.map((x, n) => n === inicio + i ? { ...x, ...m } : x))
    for (const [i, a] of arquivos.entries()) {
      muda(i, { estado: 'enviando' })
      try {
        const { url } = await drive({ acao: 'iniciar', job_id: id, nome: a.name, tipo: a.type, tamanho: a.size })
        const fileId = await subir(url!, a, p => muda(i, { progresso: p }))
        await drive({ acao: 'concluir', job_id: id, file_id: fileId })
        muda(i, { estado: 'ok', progresso: 1 })
      } catch (e) {
        muda(i, { estado: 'erro', erro: (e as Error).message })
      }
    }
    await carregarEnviados()
  }

  if (erro && !job) return <><p className="voltar"><Link to="/agenda">Voltar à agenda</Link></p><p className="erro" role="alert">{erro}</p></>
  if (!job) return <p className="subtitulo">Carregando trabalho…</p>
  const aceita = job.status === 'publicado' || job.status === 'realizado'

  return (
    <>
      <p className="voltar"><Link to="/agenda">Voltar à agenda</Link></p>
      <div className="cabecalho">
        <div>
          <h1 className="titulo">{job.title}</h1>
          <p className="subtitulo">{TIPO_LABEL[job.type]}. {[job.location, job.city].filter(Boolean).join(', ')}</p>
        </div>
      </div>

      <ol className="folha-dias">
        {dias.map(d => (
          <li key={d.id}>
            <span className="folha-data">{diaSemana(d.starts_at)}, {dataCurta(d.starts_at)}</span>
            <span className="folha-hora">{faixa(d.starts_at, d.ends_at)}</span>
          </li>
        ))}
      </ol>

      <section className="secao" aria-labelledby="enviar">
        <h2 id="enviar">Enviar fotos e vídeos</h2>
        {aceita ? (
          <>
            <p>Os arquivos vão para a pasta deste trabalho no Drive da Retratus. Mantenha o app aberto até terminar.</p>
            <input ref={entrada} type="file" accept="image/*,video/*" multiple hidden
              onChange={e => { const a = [...(e.target.files ?? [])]; e.target.value = ''; if (a.length) void enviar(a) }} />
            <div><button className="btn" disabled={enviando} onClick={() => entrada.current?.click()}>{enviando ? 'Enviando…' : 'Escolher fotos e vídeos'}</button></div>
          </>
        ) : <div className="vazio"><strong>Este trabalho não recebe mídias.</strong></div>}
        {erro && <p className="erro" role="alert">{erro}</p>}
        {fila.length > 0 && (
          <ul className="lista lista-midias" aria-live="polite">
            {fila.map((f, i) => (
              <li key={i}>
                <div className="midia-info">
                  <div className="nome">{f.nome}</div>
                  <div className="meta">
                    {f.estado === 'esperando' && 'Na fila'}
                    {f.estado === 'enviando' && <><progress value={f.progresso} max={1} /> {Math.round(f.progresso * 100)}%</>}
                    {f.estado === 'ok' && 'Enviado'}
                    {f.estado === 'erro' && <span className="erro">{f.erro}</span>}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="secao" aria-labelledby="meus-envios">
        <h2 id="meus-envios">O que você já enviou</h2>
        {enviados === null && <p className="subtitulo">Carregando…</p>}
        {enviados?.length === 0 && <div className="vazio"><strong>Nada enviado ainda.</strong></div>}
        {!!enviados?.length && (
          <ul className="lista lista-midias">
            {enviados.map(m => (
              <li key={m.id}>
                <div className="midia-info">
                  <div className="nome"><span className={`tipo-marca tipo-${m.kind}`}>{MIDIA_LABEL[m.kind]}</span>{m.title}</div>
                  <div className="meta">Enviado em {dataHora(m.created_at)}</div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  )
}
