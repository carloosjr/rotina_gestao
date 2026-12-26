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
const responder = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } })

async function enviarDM(token: string, destinatario: string, texto: string) {
  const chamar = async (rota: string, corpo: unknown) => {
    const r = await fetch(`https://discord.com/api/v10${rota}`, {
      method: 'POST',
      headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(corpo),
    })
    if (!r.ok) throw new Error(`Discord ${r.status}: ${await r.text()}`)
    return r.json()
  }
  const dm = await chamar('/users/@me/channels', { recipient_id: destinatario })
  const pessoa = dm.recipients?.[0]
  const msg = await chamar(`/channels/${dm.id}/messages`, { content: texto.slice(0, 1900), allowed_mentions: { parse: [] } })
  // Devolvido no teste, para conferir quem enviou e quem recebeu
  return { bot: msg.author?.username, destinatario: pessoa?.global_name || pessoa?.username, usuario: pessoa?.username }
}

serve(async (req) => {
  const segredo = Deno.env.get('ROTINA_PLANTAO_SEGREDO')
  if (!segredo || req.headers.get('x-segredo') !== segredo) return responder({ error: 'não autorizado' }, 401)

  try {
    const corpo = await req.json().catch(() => ({}))
    const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

    const { data: configs, error: erroConfig } = await db.from('rotina_operacional_config')
      .select('chave,valor').in('chave', ['plantao_config', 'discord'])
    if (erroConfig) throw erroConfig
    const salvo = configs?.find((c) => c.chave === 'plantao_config')?.valor || {}
    const cfg = { ...PADRAO, ...salvo, alertas: { ...PADRAO.alertas, ...salvo.alertas } }
    const token = String(configs?.find((c) => c.chave === 'discord')?.valor?.botToken || Deno.env.get('DISCORD_BOT_TOKEN') || '').trim()
    const destino = String(cfg.alertas.destinatario || '').trim()

    if (corpo.teste) {
      const envio = await enviarDM(token, destino, '✅ Teste dos alertas do plantão noturno. Os avisos vão chegar por aqui, de segunda a sexta.')
      return responder({ ok: true, teste: true, ...envio })
    }
    if (!cfg.alertas.ativo || !destino) return responder({ ok: true, motivo: 'alertas desligados' })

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
    if (agora <= fim) {
      for (const c of CANAIS) {
        if (!a.canaisReal?.[c.id] && agora >= minutos(c.previsto) + cfg.toleranciaMin) {
          alertas.push({ chave: `canal:${c.id}`, texto: `🔴 **${c.canal}**: ninguém registrou entrada (previsto ${c.previsto}).` })
        }
      }
    }
    for (const i of abertos) {
      const min = turno(hora) - turno(i.inicio)
      if (min > cfg.limiteMin) alertas.push({ chave: `item:${i.id}`, texto: `⏳ **${i.nome}**: aberto há ${min} min (desde ${i.inicio}).` })
    }
    if (agora >= fim) {
      const semEntrada = CANAIS.filter((c) => !a.canaisReal?.[c.id]).map((c) => c.canal)
      if (semEntrada.length || abertos.length) {
        alertas.push({
          chave: 'fim',
          texto: `🌙 **Fim do turno com pendências**\n${semEntrada.length ? `Sem entrada: ${semEntrada.join(', ')}.\n` : ''}${abertos.length ? `Sem horário de fim: ${abertos.map((i) => i.nome).join(', ')}.` : ''}`,
        })
      }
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
      await enviarDM(token, destino, `**Plantão ${data.slice(8, 10)}/${data.slice(5, 7)} · ${hora}**\n` +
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
