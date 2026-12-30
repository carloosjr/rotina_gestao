// Alertas do plantão noturno por mensagem direta no Discord.
// Chamada a cada 5 minutos pelo pg_cron (ver rotina_gestao_plantao_alertas.sql).
import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.8"

// Mesmos canais e padrões do painel (index.html)
const CANAIS = [
  { id: 'grupos', canal: 'Grupos', previsto: '18:00' },
  { id: 'linha', canal: 'Linha', previsto: '19:00' },
  { id: 'workdesk', canal: 'Workdesk', previsto: '19:00' },
  { id: 'chat', canal: 'Chat', previsto: '20:00' },
]
const PADRAO = { fim: '22:00', limiteMin: 30, toleranciaMin: 15, alertas: { ativo: true, destinatario: '900696146849173544' } }

const minutos = (h: string) => { const [a, b] = h.split(':').map(Number); return a * 60 + b }
// Antes do meio-dia é a madrugada seguinte do mesmo turno
const turno = (h: string) => { const m = minutos(h); return m < 720 ? m + 1440 : m }
// O navegador chama a função só para os testes da tela Integrações Discord
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info' }
const responder = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

// Um exemplo de cada disparo, com números fictícios
const TESTES: Record<string, string> = {
  fila: '🚨 **FILA às 20:00** · Suporte: 3 na fila · Plantão Noturno: 1 na fila',
  captura: '📸 **Plantão às 20:00**\nTV · Suporte | Atendimentos com a tag Plantão Noturno\n(no aviso real, as imagens vão anexadas)',
  falta: '🚨 **Captura das 20:00 não chegou**\nFaltam: tv-suporte.',
  semfim: '⏳ **Fila com 3 ticket(s)**: aberto há 35 min (desde 19:25).',
  lembrete: '⏰ **Falta encerrar o plantão até as 22h**\nOs lançamentos estão em dia. Só falta encerrar.',
  fechamento: '🌙 **Fechamento do plantão**\n✅ Todos os lançamentos foram feitos.',
}

// Quem está logado no app e é administrador
async function ehAdmin(req: Request) {
  const autorizacao = req.headers.get('authorization')
  if (!autorizacao) return false
  const usuario = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: autorizacao } } })
  const { data, error } = await usuario.rpc('is_admin')
  return !error && data === true
}

// Capturas: uma rodada a cada 30 minutos, de segunda a sexta
const TELAS = ['tv-suporte', 'setor']
const WORKFLOW = 'https://api.github.com/repos/carloosjr/rotina_gestao/actions/workflows/print-plantao.yml/dispatches'

function agoraLocal() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Fortaleza', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date()).map((x) => [x.type, x.value]))
  return { data: `${p.year}-${p.month}-${p.day}`, hora: `${p.hour}:${p.minute}` }
}

// Horário de captura em andamento; null fora da janela. Vai das 19:00 às 22:00, e às quintas e
// sextas até 00:00. O último horário aceita atraso de 29 minutos. `noite` é a data do plantão
function rodada(data: string, hora: string) {
  const agora = turno(hora)
  const dia = new Date(`${data}T12:00:00Z`)
  if (minutos(hora) < 720) dia.setUTCDate(dia.getUTCDate() - 1) // depois da meia-noite, ainda é a noite anterior
  const semana = dia.getUTCDay()
  const ultimo = semana === 4 || semana === 5 ? 24 * 60 : 22 * 60
  if (semana === 0 || semana === 6 || agora < 19 * 60 || agora >= ultimo + 30) return null
  const inicio = agora - (agora % 30)
  const rotulo = `${String(Math.floor(inicio / 60) % 24).padStart(2, '0')}:${String(inicio % 60).padStart(2, '0')}`
  return { noite: dia.toISOString().slice(0, 10), rotulo, passados: agora - inicio, desde: `${data}T${rotulo}:00-03:00` }
}

// Uma linha com quem está na fila segundo as capturas; vazio quando não há fila
function avisoFila(capturas: any[], hora: string) {
  const filas = capturas.flatMap((c) => {
    const [nome, total] = c.tela === 'tv-suporte' ? ['Suporte', c.metricas?.na_fila]
      : c.tela === 'setor' ? ['Plantão Noturno', c.metricas?.plantao?.na_fila] : ['', 0]
    return Number(total) > 0 ? [`${nome}: ${total} na fila`] : []
  })
  return filas.length ? `🚨 **FILA às ${hora}** · ${filas.join(' · ')}` : ''
}

// Envia a cada pessoa. Só falha se ninguém receber, para a nova tentativa não repetir em quem já recebeu
async function avisar(token: string, destinos: string[], texto: string, imagens: { nome: string; bytes: Uint8Array }[] = []) {
  const envios: any[] = []
  let falha: unknown = new Error('Nenhum destinatário configurado')
  for (const id of destinos) {
    try {
      envios.push(await enviarDM(token, id, texto, imagens))
    } catch (e) {
      falha = e
      console.error('DM não enviada:', id, (e as Error).message)
    }
  }
  if (!envios.length) throw falha
  return envios[0]
}

async function telasSalvas(db: any, desde: string): Promise<string[]> {
  const { data, error } = await db.from('rotina_gestao_plantao_capturas').select('tela').gte('capturado_em', desde)
  if (error) throw error
  return (data || []).map((x: any) => x.tela)
}

// Reserva uma ação para acontecer uma vez só
async function reservar(db: any, data: string, chave: string) {
  const { data: novos, error } = await db.from('rotina_gestao_plantao_alertas')
    .upsert([{ data, chave }], { onConflict: 'data,chave', ignoreDuplicates: true }).select('chave')
  if (error) throw error
  return !!novos?.length
}

// Rodada incompleta: pede nova execução ao GitHub a cada 10 minutos e avisa depois de 15
async function vigiarCapturas(db: any, token: string, destinos: string[]) {
  const { data, hora } = agoraLocal()
  const r = rodada(data, hora)
  if (!r) return
  const noite = r.noite
  const salvas = await telasSalvas(db, r.desde)
  const faltam = TELAS.filter((t) => !salvas.includes(t))
  if (!faltam.length) return

  const github = Deno.env.get('ROTINA_GITHUB_TOKEN')
  const chave = `print-disparo:${r.rotulo}:${Math.floor(r.passados / 10)}`
  if (github && await reservar(db, noite, chave)) {
    const resposta = await fetch(WORKFLOW, {
      method: 'POST',
      headers: { Authorization: `Bearer ${github}`, Accept: 'application/vnd.github+json', 'User-Agent': 'rotina-gestao' },
      body: JSON.stringify({ ref: 'main', inputs: { forcar: 'false' } }),
    })
    if (!resposta.ok) {
      console.error('Disparo da captura recusado:', resposta.status, await resposta.text())
      await db.from('rotina_gestao_plantao_alertas').delete().eq('data', noite).eq('chave', chave)
    }
  }

  const aviso = `print-falta:${r.rotulo}`
  if (r.passados >= 15 && destinos.length && await reservar(db, noite, aviso)) {
    try {
      await avisar(token, destinos, `🚨 **Captura das ${r.rotulo} não chegou**\nFaltam: ${faltam.join(', ')}.\nDisparo manual: https://github.com/carloosjr/rotina_gestao/actions/workflows/print-plantao.yml`)
    } catch (e) {
      await db.from('rotina_gestao_plantao_alertas').delete().eq('data', noite).eq('chave', aviso)
      throw e
    }
  }
}

// Fechamento: o responsável encerra no app até as 22h, todos os dias. Às 21h30 ele recebe um
// lembrete; às 22h15 o resumo vai para o gestor, tenha o plantão sido encerrado ou não
const APP = 'https://monitorplantaonoturno.vercel.app'
const FECHA_AS = 22 * 60

async function fecharPlantao(db: any, token: string, destinos: string[]) {
  const { data, hora } = agoraLocal()
  const dia = new Date(`${data}T12:00:00Z`)
  if (minutos(hora) < 720) dia.setUTCDate(dia.getUTCDate() - 1)
  const noite = dia.toISOString().slice(0, 10)
  const semana = dia.getUTCDay()
  const fim = FECHA_AS
  const agora = turno(hora)
  const lembrete = agora >= fim - 30 && agora < fim
  const resumo = agora >= fim + 15 && agora <= fim + 90
  if (semana === 0 || semana === 6 || (!lembrete && !resumo)) return

  const chaveConfig = `plantao_fechamento_${noite}`
  const [diaria, capturas, registro] = await Promise.all([
    db.from('rotina_operacional_diaria').select('passagem_plantao').eq('data', noite).maybeSingle(),
    db.from('rotina_gestao_plantao_capturas').select('tela,capturado_em,metricas').eq('data', noite).order('capturado_em'),
    db.from('rotina_operacional_config').select('valor').eq('chave', chaveConfig).maybeSingle(),
  ])
  const erro = diaria.error || capturas.error || registro.error
  if (erro) throw erro

  const a = diaria.data?.passagem_plantao?.acompanhamento || {}
  const fechado = registro.data?.valor || {}
  const pendencias: string[] = []

  // O horário real só é lançado quando há atraso: em branco quer dizer no horário
  const atrasos = CANAIS.filter((c) => a.canaisReal?.[c.id] && turno(a.canaisReal[c.id]) > turno(c.previsto))
    .map((c) => `${c.canal} ${turno(a.canaisReal[c.id]) - turno(c.previsto)} min`)
  if (atrasos.length) pendencias.push(`Canais com atraso: ${atrasos.join(', ')}`)
  const abertos = [
    ...(a.groupLogs || []).filter((g: any) => !g.fim).map((g: any) => g.nome),
    ...(a.queueLogs || []).filter((f: any) => !f.fim).map((f: any) => `fila com ${f.quantidade}`),
  ]
  if (abertos.length) pendencias.push(`Sem horário de fim: ${abertos.join(', ')}`)
  if (!(a.ligacoes || []).length && !fechado.semLigacoes) pendencias.push('Ligações não informadas (nem como zero)')

  // Um horário conta quando tem a TV e os atendimentos do plantão
  const horarios: Record<number, Set<string>> = {}
  const horaDe = (c: any) => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Fortaleza', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(c.capturado_em))
  for (const c of capturas.data || []) {
    const local = horaDe(c)
    const h = turno(local) - (turno(local) % 30)
    if (TELAS.includes(c.tela)) (horarios[h] ||= new Set()).add(c.tela)
  }
  const esperados = (fim - 19 * 60) / 30 + 1
  const completos = Object.entries(horarios).filter(([h, telas]) => Number(h) >= 19 * 60 && Number(h) <= fim && telas.size === TELAS.length).length
  if (completos < esperados) pendencias.push(`Capturas: ${completos} de ${esperados} horários`)

  const tag = (capturas.data || []).filter((c: any) => c.tela === 'setor' && c.metricas?.plantao && turno(horaDe(c)) < fim + 30).at(-1)
  // Só informa: não é pendência nem entra na saúde do plantão
  let naTag = ''
  if (tag) {
    const quando = turno(horaDe(tag)) >= fim ? 'depois do encerramento das 22h' : 'antes do encerramento'
    const sobra = [['na fila', tag.metricas.plantao.na_fila], ['no limbo', tag.metricas.plantao.limbo], ['em andamento', tag.metricas.plantao.em_andamento]].filter(([, v]) => Number(v) > 0)
    if (sobra.length) naTag = `ℹ️ Na tag Plantão Noturno ${quando} (captura das ${horaDe(tag)}): ${sobra.map(([n, v]) => `${v} ${n}`).join(', ')}`
  }
  if (lembrete) {
    if (fechado.por) return
    const { data: conf, error } = await db.from('rotina_operacional_config').select('valor').eq('chave', 'plantao_encarregado').maybeSingle()
    if (error) throw error
    const encarregado = conf?.valor
    if (!encarregado?.id || !await reservar(db, noite, 'lembrete-fechamento')) return
    // As capturas seguem sozinhas: o lembrete só cobra o que depende de quem está no turno
    const suas = pendencias.filter((p) => !p.startsWith('Capturas'))
    try {
      await enviarDM(token, encarregado.id, [
        `⏰ **${encarregado.nome}, falta encerrar o plantão até as 22h**`,
        suas.length ? `Pendências agora:\n${suas.map((p) => `• ${p}`).join('\n')}` : 'Os lançamentos estão em dia. Só falta encerrar.',
        `Abra ${APP} e clique em **Encerrar plantão**, no fim da tela de Acompanhamento.`,
      ].join('\n'))
    } catch (e) {
      console.error('Lembrete do fechamento:', (e as Error).message)
      if (destinos.length) await avisar(token, destinos, `⚠️ Não consegui mandar o lembrete de fechamento para ${encarregado.nome}. Vale avisar por outro canal.`)
    }
    return
  }
  if (!destinos.length) return
  if (!fechado.por) pendencias.push('Plantão não foi encerrado no app')

  if (!await reservar(db, noite, 'fechamento')) return
  try {
    const { error } = await db.from('rotina_operacional_config').upsert({
      chave: chaveConfig, valor: { ...fechado, resultado: { pendencias, em: new Date().toISOString() } }, updated_at: new Date().toISOString(),
    }, { onConflict: 'chave' })
    if (error) throw error
    await avisar(token, destinos, [
      `🌙 **Fechamento do plantão ${noite.slice(8, 10)}/${noite.slice(5, 7)}**`,
      pendencias.length ? `⚠️ ${pendencias.length} pendência(s):\n${pendencias.map((p) => `• ${p}`).join('\n')}` : '✅ Todos os lançamentos foram feitos.',
      naTag,
      fechado.por ? `Encerrado por ${fechado.por}.` : '',
      fechado.observacao ? `Observação: ${fechado.observacao}` : '',
    ].filter(Boolean).join('\n'))
  } catch (e) {
    await db.from('rotina_gestao_plantao_alertas').delete().eq('data', noite).eq('chave', 'fechamento')
    throw e
  }
}

async function enviarDM(token: string, destinatario: string, texto: string, imagens: { nome: string; bytes: Uint8Array }[] = []) {
  const chamar = async (rota: string, corpo: unknown) => {
    const arquivo = corpo instanceof FormData
    for (let tentativa = 1; ; tentativa++) {
      const r = await fetch(`https://discord.com/api/v10${rota}`, {
        method: 'POST',
        headers: { Authorization: `Bot ${token}`, ...(arquivo ? {} : { 'Content-Type': 'application/json' }) },
        body: arquivo ? corpo : JSON.stringify(corpo),
      })
      if (r.ok) return r.json()
      if (tentativa >= 3 || (r.status !== 429 && r.status < 500)) throw new Error(`Discord ${r.status}: ${await r.text()}`)
      await new Promise((ok) => setTimeout(ok, tentativa * 2000))
    }
  }
  const dm = await chamar('/users/@me/channels', { recipient_id: destinatario })
  const pessoa = dm.recipients?.[0]
  const conteudo = { content: texto.slice(0, 1900), allowed_mentions: { parse: [] } }
  let envio: unknown = conteudo
  if (imagens.length) {
    const form = new FormData()
    form.append('payload_json', JSON.stringify(conteudo))
    imagens.forEach((x, i) => form.append(`files[${i}]`, new Blob([x.bytes], { type: 'image/jpeg' }), `${x.nome}.jpg`))
    envio = form
  }
  const msg = await chamar(`/channels/${dm.id}/messages`, envio)
  // Devolvido no teste, para conferir quem enviou e quem recebeu
  return { bot: msg.author?.username, destinatario: pessoa?.global_name || pessoa?.username, usuario: pessoa?.username }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  const segredo = Deno.env.get('ROTINA_PLANTAO_SEGREDO')
  // O segredo do print (usado pelo GitHub Actions) só permite enviar o print ou o aviso de falha
  const segredoPrint = Deno.env.get('ROTINA_PRINT_SEGREDO')
  const recebido = req.headers.get('x-segredo')
  const doPrint = !!segredoPrint && recebido === segredoPrint
  // Sem segredo, só um administrador logado, e apenas para testar
  const daTela = !recebido && await ehAdmin(req)
  if (!daTela && !doPrint && (!segredo || recebido !== segredo)) return responder({ error: 'não autorizado' }, 401)

  try {
    const corpo = await req.json().catch(() => ({}))
    const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

    const { data: configs, error: erroConfig } = await db.from('rotina_operacional_config')
      .select('chave,valor').in('chave', ['plantao_config', 'discord', 'plantao_destinos'])
    if (erroConfig) throw erroConfig
    const salvo = configs?.find((c) => c.chave === 'plantao_config')?.valor || {}
    const cfg = { ...PADRAO, ...salvo, alertas: { ...PADRAO.alertas, ...salvo.alertas } }
    const token = String(configs?.find((c) => c.chave === 'discord')?.valor?.botToken || Deno.env.get('DISCORD_BOT_TOKEN') || '').trim()
    // A supervisão e as pessoas adicionadas na tela Integrações Discord
    const extras = configs?.find((c) => c.chave === 'plantao_destinos')?.valor?.lista || []
    const destinos: string[] = [...new Set<string>([cfg.alertas.destinatario, ...extras.map((p: any) => p.id)]
      .map((id) => String(id || '').trim()).filter(Boolean))]

    if (daTela) {
      const texto = TESTES[corpo.testar]
      if (!texto) return responder({ error: 'teste desconhecido' }, 400)
      let para = destinos
      if (corpo.testar === 'lembrete') {
        const { data: conf, error } = await db.from('rotina_operacional_config').select('valor').eq('chave', 'plantao_encarregado').maybeSingle()
        if (error) throw error
        para = conf?.valor?.id ? [String(conf.valor.id)] : []
      }
      let enviados = 0
      for (const id of para) {
        await enviarDM(token, id, `🧪 **TESTE** (nada aconteceu de verdade)\n${texto}`)
          .then(() => enviados++, (e) => console.error('Teste não enviado:', id, e.message))
      }
      return responder({ enviados, total: para.length })
    }

    if (doPrint) {
      const agora = agoraLocal()
      const r = rodada(agora.data, agora.hora)
      // Consulta do GitHub antes de abrir o navegador: o que ainda falta neste horário
      if (corpo.pendentes) {
        const salvas = r ? await telasSalvas(db, r.desde) : TELAS
        return responder({ telas: TELAS.filter((t) => !salvas.includes(t)).join(',') })
      }
      // Repetições automáticas não duplicam o que já foi salvo neste horário
      const jaSalvas = r && !corpo.forcar ? await telasSalvas(db, r.desde) : []
      const NOMES: Record<string, string> = { 'tv-suporte': 'TV · Suporte', 'tv-prime': 'TV · Prime', setor: 'Atendimentos com a tag Plantão Noturno' }
      // Seis horas a menos: um disparo atrasado, já de madrugada, ainda é da noite anterior
      const noite = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Fortaleza' }).format(new Date(Date.now() - 6 * 3600_000))
      const imagens: { nome: string; bytes: Uint8Array }[] = []
      const salvos: string[] = []
      const naoSalvas: string[] = []

      const novas = (corpo.capturas || []).filter((x: any) => NOMES[x.tela] && !jaSalvas.includes(x.tela))
      for (const c of novas) {
        const bytes = Uint8Array.from(atob(c.imagem), (ch) => ch.charCodeAt(0))
        imagens.push({ nome: c.tela, bytes })
        try {
          const caminho = `${noite}/${Date.now()}-${c.tela}.jpg`
          const { error: erroImagem } = await db.storage.from('rotina-gestao-plantao-prints')
            .upload(caminho, bytes, { contentType: 'image/jpeg' })
          if (erroImagem) throw erroImagem
          const { error: erroLinha } = await db.from('rotina_gestao_plantao_capturas')
            .insert({ data: noite, tela: c.tela, metricas: c.metricas || {}, texto: c.texto || null, imagem_path: caminho })
          if (erroLinha) throw erroLinha
          salvos.push(caminho)
        } catch (e) {
          naoSalvas.push(NOMES[c.tela])
          console.error('Captura não salva:', (e as Error).message)
        }
      }

      const falhas = (corpo.falhas || []).filter((t: string) => NOMES[t] && !jaSalvas.includes(t)).map((t: string) => NOMES[t])
      const horaLocal = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Fortaleza', hour: '2-digit', minute: '2-digit' }).format(new Date())
      if (!imagens.length && !falhas.length) return responder({ ok: true, salvos, repetido: true })
      // Falha na DM não desfaz o que foi salvo; a execução fica marcada como erro no GitHub
      let dm = true
      await avisar(token, destinos, [
        avisoFila(novas, horaLocal),
        `📸 **Plantão às ${horaLocal}**`,
        imagens.map((x) => NOMES[x.nome]).join(' | '),
        falhas.length ? `⚠️ Não consegui capturar: ${falhas.join(', ')}. Veja a execução em Actions no GitHub.` : '',
        naoSalvas.length ? `⚠️ Não salvou no banco: ${naoSalvas.join(', ')}.` : '',
      ].filter(Boolean).join('\n'), imagens).catch((e) => { dm = false; console.error('DM da captura:', (e as Error).message) })
      return responder({ ok: !naoSalvas.length, salvos, dm }, naoSalvas.length ? 500 : 200)
    }

    if (corpo.teste) {
      const envio = await avisar(token, destinos, '✅ Teste dos alertas do plantão noturno. Os avisos vão chegar por aqui, de segunda a sexta.')
      return responder({ ok: true, teste: true, ...envio })
    }
    // Vale mesmo com os demais alertas desligados; um erro aqui não interrompe os outros
    if (!corpo.simular) await vigiarCapturas(db, token, destinos).catch((e) => console.error('Vigia das capturas:', (e as Error).message))
    if (!corpo.simular) await fecharPlantao(db, token, destinos).catch((e) => console.error('Fechamento:', (e as Error).message))
    if (!cfg.alertas.ativo || !destinos.length) return responder({ ok: true, motivo: 'alertas desligados' })

    // Data e hora locais; `simular` permite conferir outro momento sem enviar nada
    const partes = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Fortaleza', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date()).map((p) => [p.type, p.value]))
    const data: string = (corpo.simular && corpo.data) || `${partes.year}-${partes.month}-${partes.day}`
    const hora: string = (corpo.simular && corpo.hora) || `${partes.hour}:${partes.minute}`
    const semana = new Date(`${data}T12:00:00Z`).getUTCDay()
    if (semana === 0 || semana === 6) return responder({ ok: true, motivo: 'fim de semana' })

    const agora = minutos(hora)
    const fim = turno(cfg.fim)
    if (agora < minutos(CANAIS[0].previsto) || agora > fim + 60) return responder({ ok: true, motivo: 'fora do turno' })

    const { data: linha, error } = await db.from('rotina_operacional_diaria')
      .select('passagem_plantao').eq('data', data).maybeSingle()
    if (error) throw error
    const a = linha?.passagem_plantao?.acompanhamento || {}
    const abertos = [
      ...(a.groupLogs || []).filter((g: any) => !g.fim).map((g: any) => ({ id: g.id, nome: g.nome, inicio: g.inicio })),
      ...(a.queueLogs || []).filter((f: any) => !f.fim).map((f: any) => ({ id: f.id, nome: `Fila com ${f.quantidade} ticket(s)`, inicio: f.inicio })),
    ]

    const alertas: { chave: string; texto: string }[] = []
    for (const i of abertos) {
      const min = turno(hora) - turno(i.inicio)
      if (min > cfg.limiteMin) alertas.push({ chave: `item:${i.id}`, texto: `⏳ **${i.nome}**: aberto há ${min} min (desde ${i.inicio}).` })
    }
    if (corpo.simular) return responder({ ok: true, data, hora, alertas })
    if (!alertas.length) return responder({ ok: true, enviados: 0 })

    // Reserva antes de enviar, para cada aviso sair uma vez só
    const { data: novos, error: erroReserva } = await db.from('rotina_gestao_plantao_alertas')
      .upsert(alertas.map((x) => ({ data, chave: x.chave })), { onConflict: 'data,chave', ignoreDuplicates: true })
      .select('chave')
    if (erroReserva) throw erroReserva
    const chaves = (novos || []).map((n: any) => n.chave)
    if (!chaves.length) return responder({ ok: true, enviados: 0 })

    try {
      await avisar(token, destinos, `**Plantão ${data.slice(8, 10)}/${data.slice(5, 7)} · ${hora}**\n` +
        alertas.filter((x) => chaves.includes(x.chave)).map((x) => x.texto).join('\n'))
    } catch (e) {
      await db.from('rotina_gestao_plantao_alertas').delete().eq('data', data).in('chave', chaves)
      throw e
    }
    return responder({ ok: true, enviados: chaves.length })
  } catch (e) {
    console.error(e)
    return responder({ error: (e as Error).message }, 500)
  }
})
