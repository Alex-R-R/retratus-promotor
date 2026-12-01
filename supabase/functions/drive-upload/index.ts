// Envio de fotos e vídeos do promotor para o Google Drive da empresa.
// 1. "iniciar": confere a escala, garante a pasta e abre um envio retomável no Drive.
//    O celular manda o arquivo direto para o Google pela URL devolvida.
// 2. "concluir": confere que o arquivo está na pasta do promotor e registra em media_items.
// Segredos: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const RAIZ = 'Retratus · Mídias'
const FUSO = 'America/Belem'
const DRIVE = 'https://www.googleapis.com/drive/v3/files'

const resposta = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

class Recusa extends Error { constructor(msg: string, public status = 400) { super(msg) } }

async function tokenGoogle() {
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: Deno.env.get('GOOGLE_CLIENT_ID')!,
      client_secret: Deno.env.get('GOOGLE_CLIENT_SECRET')!,
      refresh_token: Deno.env.get('GOOGLE_REFRESH_TOKEN')!,
      grant_type: 'refresh_token',
    }),
  })
  if (!r.ok) {
    console.error('token google', r.status, await r.text())
    throw new Recusa('O app perdeu o acesso ao Google Drive. Avise a gestão.', 502)
  }
  return (await r.json()).access_token as string
}

async function criarPasta(token: string, nome: string, pai?: string) {
  const r = await fetch(`${DRIVE}?fields=id`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: nome, mimeType: 'application/vnd.google-apps.folder', parents: pai ? [pai] : undefined }),
  })
  if (!r.ok) throw new Recusa('Não foi possível criar a pasta no Drive.', 502)
  return (await r.json()).id as string
}

/** Pasta guardada pela chave; cria no Drive se ainda não existir. */
async function pasta(admin: SupabaseClient, token: string, chave: string, nome: string, pai?: string) {
  const achada = await admin.from('drive_folders').select('folder_id').eq('key', chave).maybeSingle()
  if (achada.data) return achada.data.folder_id as string
  const id = await criarPasta(token, nome, pai)
  await admin.from('drive_folders').upsert({ key: chave, folder_id: id }, { onConflict: 'key', ignoreDuplicates: true })
  const final = (await admin.from('drive_folders').select('folder_id').eq('key', chave).single()).data!.folder_id as string
  // Dois envios ao mesmo tempo: fica a pasta registrada primeiro, a outra vai para a lixeira.
  if (final !== id) await fetch(`${DRIVE}/${id}`, { method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) })
  return final
}

const dia = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(new Date(iso))

/** "2026-12-05 · Feira X · Ana Souza" ou "2026-12-05 a 2026-12-08 · Ação Y · Ana Souza". */
function nomePasta(dias: { starts_at: string }[], titulo: string, promotor: string) {
  const datas = dias.map(d => dia(d.starts_at)).sort()
  const periodo = datas[0] === datas[datas.length - 1] ? datas[0] : `${datas[0]} a ${datas[datas.length - 1]}`
  return `${periodo} · ${titulo} · ${promotor}`.replace(/[\\/]/g, '-')
}

/** Confere a escala e devolve a pasta do promotor neste trabalho. */
async function pastaDoPromotor(admin: SupabaseClient, token: string, jobId: string, userId: string) {
  const [job, escala, dias, perfil] = await Promise.all([
    admin.from('jobs').select('title,status').eq('id', jobId).maybeSingle(),
    admin.from('selections').select('promoter_id').eq('job_id', jobId).eq('promoter_id', userId).limit(1),
    admin.from('job_days').select('starts_at').eq('job_id', jobId),
    admin.from('profiles').select('full_name').eq('id', userId).single(),
  ])
  if (!job.data || !escala.data?.length) throw new Recusa('Você não está escalado neste trabalho.', 403)
  if (!['publicado', 'realizado'].includes(job.data.status)) throw new Recusa('Este trabalho não recebe mídias.')
  if (!dias.data?.length) throw new Recusa('Trabalho sem dias definidos.')
  const raiz = await pasta(admin, token, 'raiz', RAIZ)
  return pasta(admin, token, `${jobId}:${userId}`, nomePasta(dias.data, job.data.title, perfil.data!.full_name), raiz)
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const url = Deno.env.get('SUPABASE_URL')!
    const usuario = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } })
    const { data: { user } } = await usuario.auth.getUser()
    if (!user) throw new Recusa('Entre de novo no app.', 401)
    const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

    const corpo = await req.json()
    const jobId = String(corpo.job_id ?? '')
    if (!/^[0-9a-f-]{36}$/.test(jobId)) throw new Recusa('Trabalho inválido.')
    const token = await tokenGoogle()
    const pastaId = await pastaDoPromotor(admin, token, jobId, user.id)

    if (corpo.acao === 'iniciar') {
      const tipo = String(corpo.tipo ?? '')
      if (!/^(image|video)\//.test(tipo)) throw new Recusa('Envie só fotos ou vídeos.')
      const nome = String(corpo.nome ?? 'arquivo').slice(0, 200)
      const r = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': tipo,
          'X-Upload-Content-Length': String(Number(corpo.tamanho) || 0),
          // O Google libera o envio direto do navegador só para a origem informada aqui.
          Origin: req.headers.get('Origin') ?? '',
        },
        body: JSON.stringify({ name: nome, parents: [pastaId] }),
      })
      const destino = r.headers.get('Location')
      if (!r.ok || !destino) throw new Recusa('O Drive recusou o envio. Tente de novo.', 502)
      return resposta({ url: destino })
    }

    if (corpo.acao === 'concluir') {
      const fileId = String(corpo.file_id ?? '')
      if (!/^[\w-]{10,}$/.test(fileId)) throw new Recusa('Arquivo inválido.')
      const r = await fetch(`${DRIVE}/${fileId}?fields=name,mimeType,parents,webViewLink`, { headers: { Authorization: `Bearer ${token}` } })
      const f = r.ok ? await r.json() : null
      if (!f?.parents?.includes(pastaId)) throw new Recusa('Arquivo não encontrado na sua pasta.', 404)
      const titulo = String(f.name).trim().slice(0, 120).trim() || 'Arquivo'
      const { error } = await admin.from('media_items').insert({
        job_id: jobId, url: f.webViewLink, title: titulo,
        kind: String(f.mimeType).startsWith('video/') ? 'video' : 'foto', added_by: user.id,
      })
      if (error) throw new Recusa(error.message)
      return resposta({ ok: true })
    }

    throw new Recusa('Ação inválida.')
  } catch (e) {
    if (e instanceof Recusa) return resposta({ error: e.message }, e.status)
    console.error(e)
    return resposta({ error: 'Falha no envio. Tente de novo.' }, 500)
  }
})
