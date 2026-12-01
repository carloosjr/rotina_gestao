// Slash commands de relatorio de ponto (RHiD x Operacional Diario).
// Le o snapshot que a automacao_ponto grava em escala_diaria.dados.ponto_rhid
// e a tabela atrasos/profiles. Responde direto (interaction response type 4).
// deno-lint-ignore-file no-explicit-any

const FUSO = 'America/Campo_Grande'
const COR = 0xed4245
const COMANDOS = ['ponto-hoje', 'atrasos', 'ranking-atrasos', 'atrasos-colaborador', 'ponto']

type Resp = { content?: string; embeds?: any[]; flags?: number }

export const ehComandoPonto = (nome: string) => COMANDOS.includes(nome)

// ---------- utilitarios ----------
const normalizar = (t: unknown) =>
  String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s*\(.*?\)\s*/g, ' ').toLowerCase().replace(/\s+/g, ' ').trim()

function hojeISO(offset = 0) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(new Date(Date.now() + offset * 86400000))
}
const dataBR = (iso: string) => iso.split('-').reverse().join('/')

function parseData(texto?: string | null): string | null {
  if (!texto) return null
  const t = texto.trim().toLowerCase()
  if (t === 'hoje') return hojeISO()
  if (t === 'ontem') return hojeISO(-1)
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t
  const m = t.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/)
  if (m) {
    const ano = m[3] ? (m[3].length === 2 ? `20${m[3]}` : m[3]) : hojeISO().slice(0, 4)
    return `${ano}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
  }
  return null
}

const dur = (min: number) => {
  const h = Math.floor(min / 60), m = min % 60
  return h > 0 ? `${h}h${String(m).padStart(2, '0')}m` : `${m}m`
}
const inicioFaixa = (f: string) => {
  const m = String(f || '').match(/(\d{1,2}):(\d{2})/)
  return m ? Number(m[1]) * 60 + Number(m[2]) : 9999
}
function agrupar(lista: any[], chave: (c: any) => string): [string, any[]][] {
  const mapa: Record<string, any[]> = {}
  for (const i of lista) (mapa[chave(i)] ||= []).push(i)
  return Object.entries(mapa).sort((a, b) => inicioFaixa(a[0]) - inicioFaixa(b[0]))
}
function camposDeLinhas(titulo: string, linhas: string[]) {
  const campos: { name: string; value: string; inline: boolean }[] = []
  let atual = '', parte = 1
  const nome = () => (parte === 1 ? titulo : `${titulo} (cont.)`)
  for (const l of linhas) {
    if (atual && atual.length + l.length + 1 > 1000) {
      campos.push({ name: nome(), value: atual, inline: false }); atual = ''; parte++
    }
    atual += (atual ? '\n' : '') + l
  }
  if (atual) campos.push({ name: nome(), value: atual, inline: false })
  return campos
}

async function buscarSnapshot(supabase: any, dataISO: string) {
  const { data: esc } = await supabase.from('escala_diaria').select('dados').eq('data_escala', dataISO).maybeSingle()
  if (esc?.dados?.ponto_rhid) return esc.dados.ponto_rhid
  const { data: cfg } = await supabase.from('rotina_operacional_config').select('valor').eq('chave', `ponto_rhid_diario_${dataISO}`).maybeSingle()
  return cfg?.valor ?? null
}

// ---------- blocos de relatorio ----------
function camposEntrada(colabs: any[]) {
  const itens = colabs.filter((c) => c.status_entrada === 'atraso' || c.status_entrada === 'sem_batida')
  const out: any[] = []
  for (const [faixa, grupo] of agrupar(itens, (c) => c.faixa || 'Sem faixa')) {
    grupo.sort((a, b) => (a.status_entrada === 'atraso' ? 0 : 1) - (b.status_entrada === 'atraso' ? 0 : 1) || a.nome.localeCompare(b.nome))
    out.push(...camposDeLinhas(`🕒 Início — Grupo ${faixa}`, grupo.map((c) =>
      c.status_entrada === 'atraso'
        ? `• **${c.nome}** (${c.fila}): bateu \`${c.entrada_1}\` (**+${c.minutos_atraso} min**)`
        : `• ⚠️ **${c.nome}** (${c.fila}): sem batida (+${c.minutos_atraso} min)`)))
  }
  return out
}
function camposIntervalo(colabs: any[]) {
  const itens = colabs.filter((c) => c.status_intervalo === 'atraso' || c.status_intervalo === 'estourou_andamento')
  const out: any[] = []
  for (const [faixa, grupo] of agrupar(itens, (c) => c.faixa_intervalo || 'Sem faixa')) {
    out.push(...camposDeLinhas(`🍽️ Almoço — Grupo ${faixa}`, grupo.map((c) =>
      c.status_intervalo === 'estourou_andamento'
        ? `• **${c.nome}** (${c.fila}): saiu \`${c.saida_1}\`, sem retorno há **${dur(c.duracao_intervalo)}** (+${c.excesso_intervalo} min)`
        : `• **${c.nome}** (${c.fila}): \`${c.saida_1}\` às \`${c.entrada_2}\` (**${dur(c.duracao_intervalo)}**, +${c.excesso_intervalo} min)`)))
  }
  return out
}
function camposSaida(colabs: any[]) {
  const itens = colabs.filter((c) => c.status_saida === 'apos_horario' || c.status_saida === 'sem_batida')
  const out: any[] = []
  for (const [faixa, grupo] of agrupar(itens, (c) => c.faixa || 'Sem faixa')) {
    out.push(...camposDeLinhas(`🌙 Saída — Grupo ${faixa}`, grupo.map((c) =>
      c.status_saida === 'sem_batida'
        ? `• ⚠️ **${c.nome}** (${c.fila}): fim \`${c.saida_prevista}\`, sem batida de saída (+${c.minutos_apos_saida} min)`
        : `• **${c.nome}** (${c.fila}): fim \`${c.saida_prevista}\`, saiu \`${c.saida_final}\` (**+${c.minutos_apos_saida} min**)`)))
  }
  return out
}

// Embed: max 25 campos / 6000 chars
function montarEmbed(titulo: string, snap: any, dataISO: string, iniciais: any[], campos: any[], descricao?: string) {
  const embed: any = { title: `${titulo} — ${dataBR(dataISO)}`, color: COR, fields: [...iniciais] }
  if (descricao) embed.description = descricao
  if (snap?.hora_ref) embed.footer = { text: `Snapshot das ${snap.hora_ref} • RHiD x Operacional Diário` }
  let total = embed.title.length + (embed.footer?.text.length ?? 0) + iniciais.reduce((s, f) => s + f.name.length + f.value.length, 0)
  let usados = 0
  for (const c of campos) {
    const tam = c.name.length + c.value.length
    if (embed.fields.length >= 24 || total + tam > 5600) break
    embed.fields.push(c); total += tam; usados++
  }
  if (usados < campos.length) {
    embed.fields.push({ name: '…', value: `Mais ${campos.length - usados} bloco(s) omitido(s). Consulte o painel Ponto Diário no sistema.`, inline: false })
  }
  return embed
}

// ---------- comandos ----------
async function pontoHoje(supabase: any, opts: Record<string, any>): Promise<Resp> {
  const dataISO = parseData(opts.data) || hojeISO()
  const snap = await buscarSnapshot(supabase, dataISO)
  if (!snap || !Array.isArray(snap.colaboradores)) {
    return { content: `ℹ️ Sem snapshot de ponto para **${dataBR(dataISO)}** (a automação ainda não rodou nesse dia).` }
  }
  const r = snap.resumo || {}, rg = snap.regras || {}
  const resumo = [{
    name: `📊 Resumo Geral (${r.total_escalados ?? snap.colaboradores.length} escalados)`,
    inline: false,
    value:
      `• **Entrada:** ✅ ${r.pontuais_entrada ?? 0} pontuais | 🚨 ${r.atrasos_entrada ?? 0} atrasos | ⚠️ ${r.sem_batida ?? 0} sem batida\n` +
      `• **Intervalo:** ✅ ${r.intervalo_ok ?? 0} ok | 🍽️ ${r.atrasos_intervalo ?? 0} estouraram\n` +
      `• **Saída:** ✅ ${r.saida_ok ?? 0} no horário | 🌙 ${r.saidas_apos ?? 0} após o horário\n` +
      `_Tolerâncias: Entrada +${rg.tolerancia_entrada ?? 10}m | Almoço ${dur(rg.duracao_intervalo ?? 72)} (+${rg.tolerancia_intervalo ?? 5}m) | Saída +${rg.tolerancia_saida ?? 5}m_`,
  }]
  const campos = [...camposEntrada(snap.colaboradores), ...camposIntervalo(snap.colaboradores), ...camposSaida(snap.colaboradores)]
  if (!campos.length) campos.push({ name: '✅ Sem ocorrências', value: 'Nenhum atraso, sem batida ou estouro até o momento.', inline: false })
  return { embeds: [montarEmbed('⏰ Ponto do Dia', snap, dataISO, resumo, campos)] }
}

async function atrasos(supabase: any, opts: Record<string, any>): Promise<Resp> {
  const dataISO = parseData(opts.data) || hojeISO()
  const snap = await buscarSnapshot(supabase, dataISO)
  if (!snap || !Array.isArray(snap.colaboradores)) {
    return { content: `ℹ️ Sem snapshot de ponto para **${dataBR(dataISO)}**. Use uma data como \`25/11\` ou \`2026-11-25\`.` }
  }
  const campos = [...camposEntrada(snap.colaboradores), ...camposIntervalo(snap.colaboradores)]
  return { embeds: [montarEmbed('🚨 Atrasos', snap, dataISO, [], campos, campos.length ? undefined : '✅ Nenhum atraso registrado nesse dia.')] }
}

async function ranking(supabase: any, opts: Record<string, any>): Promise<Resp> {
  const dias = Math.min(Math.max(parseInt(opts.dias, 10) || 30, 1), 365)
  const desde = hojeISO(-dias)
  const [{ data: atr }, { data: profs }] = await Promise.all([
    supabase.from('atrasos').select('user_id,data,minutos_atraso').gte('data', desde).limit(5000),
    supabase.from('profiles').select('id,nome').limit(1000),
  ])
  if (!atr?.length) return { content: `ℹ️ Nenhum atraso registrado nos últimos **${dias}** dias.` }
  const nomes: Record<string, string> = Object.fromEntries((profs || []).map((p: any) => [p.id, p.nome]))
  const por: Record<string, { qtd: number; min: number }> = {}
  for (const a of atr) { const x = (por[a.user_id] ||= { qtd: 0, min: 0 }); x.qtd++; x.min += a.minutos_atraso || 0 }
  const top = Object.entries(por).map(([id, v]) => ({ nome: nomes[id] || 'Desconhecido', ...v }))
    .sort((a, b) => b.qtd - a.qtd || b.min - a.min).slice(0, 10)
  const med = ['🥇', '🥈', '🥉']
  return { embeds: [{
    title: `🏆 Ranking de Atrasos — últimos ${dias} dias`, color: COR,
    description: top.map((t, i) => `${med[i] || `**${i + 1}.**`} **${t.nome}** — ${t.qtd} atraso(s), ${dur(t.min)} no total (média ${Math.round(t.min / t.qtd)} min)`).join('\n'),
    footer: { text: `Desde ${dataBR(desde)} • ${atr.length} atraso(s) no total` },
  }] }
}

const DIAS_SEMANA = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb']

// Atrasos de entrada de uma pessoa nos ultimos N dias (tabela atrasos)
async function atrasosColaborador(supabase: any, opts: Record<string, any>): Promise<Resp> {
  const dias = Math.min(Math.max(parseInt(opts.dias, 10) || 30, 1), 365)
  const busca = normalizar(opts.nome)
  if (!busca) return { content: 'ℹ️ Informe o nome do colaborador.' }

  const { data: profs } = await supabase.from('profiles').select('id,nome').limit(1000)
  let achados = (profs || []).filter((p: any) => normalizar(p.nome).includes(busca))
  if (!achados.length) return { content: `ℹ️ Ninguém encontrado com "${busca}".` }
  if (achados.length > 1) {
    const exato = achados.filter((p: any) => normalizar(p.nome) === busca)
    if (exato.length !== 1) {
      return { content: `ℹ️ ${achados.length} resultados. Seja mais específico: ${achados.slice(0, 10).map((p: any) => p.nome).join(', ')}${achados.length > 10 ? '…' : ''}` }
    }
    achados = exato
  }
  const pessoa = achados[0]

  const desde = hojeISO(-(dias - 1)) // inclui hoje
  const { data: atr, error } = await supabase.from('atrasos').select('data,minutos_atraso')
    .eq('user_id', pessoa.id).gte('data', desde).order('data', { ascending: false }).limit(1000)
  if (error) throw new Error(error.message)

  const embed: any = { title: `🚨 Atrasos de ${pessoa.nome} — últimos ${dias} dia(s)`, color: COR, fields: [],
    footer: { text: `Desde ${dataBR(desde)} • atrasos de entrada (tabela atrasos)` } }
  if (!atr?.length) {
    embed.description = `✅ Nenhum atraso de entrada registrado desde ${dataBR(desde)}.`
    return { embeds: [embed] }
  }
  const total = atr.reduce((s: number, a: any) => s + (a.minutos_atraso || 0), 0)
  const maior = atr.reduce((m: any, a: any) => ((a.minutos_atraso || 0) > (m.minutos_atraso || 0) ? a : m), atr[0])
  embed.description =
    `**${atr.length}** atraso(s) • **${dur(total)}** no total • média **${Math.round(total / atr.length)} min**\n` +
    `Maior: **+${maior.minutos_atraso || 0} min** em ${dataBR(maior.data)}`
  const linhas = atr.map((a: any) => `• ${dataBR(a.data)} (${DIAS_SEMANA[new Date(`${a.data}T12:00:00Z`).getUTCDay()]}) — **+${a.minutos_atraso || 0} min**`)
  const campos = camposDeLinhas('📅 Dias', linhas)
  let tam = embed.title.length + embed.description.length + embed.footer.text.length
  for (const c of campos) {
    if (embed.fields.length >= 24 || tam + c.name.length + c.value.length > 5600) break
    embed.fields.push(c); tam += c.name.length + c.value.length
  }
  return { embeds: [embed] }
}

async function pontoColaborador(supabase: any, opts: Record<string, any>): Promise<Resp> {
  const dataISO = parseData(opts.data) || hojeISO()
  const busca = normalizar(opts.nome)
  if (!busca) return { content: 'ℹ️ Informe o nome do colaborador.' }
  const snap = await buscarSnapshot(supabase, dataISO)
  if (!snap || !Array.isArray(snap.colaboradores)) return { content: `ℹ️ Sem snapshot de ponto para **${dataBR(dataISO)}**.` }
  const achados = snap.colaboradores.filter((c: any) => normalizar(c.nome).includes(busca) || normalizar(c.nome_rhid).includes(busca))
  if (!achados.length) return { content: `ℹ️ Ninguém encontrado com "${busca}" em ${dataBR(dataISO)}.` }
  if (achados.length > 5) return { content: `ℹ️ ${achados.length} resultados. Seja mais específico: ${achados.slice(0, 10).map((c: any) => c.nome).join(', ')}…` }

  const rEnt: Record<string, string> = { pontual: '✅ Pontual', atraso: '🚨 Atraso', sem_batida: '⚠️ Sem batida', aguardando: '⏳ Aguardando', folga: '🌴 Folga/Abono', isento: '➖ Isento', nao_encontrado: '❓ Não encontrado no RHiD' }
  const rInt: Record<string, string> = { ok: '✅ OK', atraso: '🍽️ Estourou', estourou_andamento: '🍽️ Estourou (em andamento)', em_almoco: '🍴 Em almoço', pendente: '—' }
  const rSai: Record<string, string> = { ok: '✅ No horário', apos_horario: '🌙 Após o horário', sem_batida: '⚠️ Sem batida de saída', pendente: '—' }
  const campos = achados.map((c: any) => ({
    name: `${c.nome} (${c.fila}) — ${c.faixa}`, inline: false,
    value:
      `• **Entrada:** \`${c.entrada_1 || '--:--'}\` — ${rEnt[c.status_entrada] || c.status_entrada}${c.status_entrada === 'atraso' ? ` (+${c.minutos_atraso} min)` : ''}\n` +
      `• **Almoço:** \`${c.saida_1 || '--:--'}\` → \`${c.entrada_2 || '--:--'}\` — ${rInt[c.status_intervalo] || c.status_intervalo}${c.duracao_intervalo ? ` (${dur(c.duracao_intervalo)})` : ''}\n` +
      `• **Saída:** \`${c.saida_final || '--:--'}\` (prevista \`${c.saida_prevista || '--:--'}\`) — ${rSai[c.status_saida] || c.status_saida}`,
  }))
  return { embeds: [montarEmbed('👤 Ponto do Colaborador', snap, dataISO, [], campos)] }
}

// Ponto de entrada: recebe o body de uma interacao type 2 (APPLICATION_COMMAND)
export async function tratarComandoPonto(supabase: any, interaction: any): Promise<Resp> {
  const canalPermitido = (Deno.env.get('PONTO_CANAL_ID') || '').trim()
  if (canalPermitido && interaction.channel_id !== canalPermitido) {
    return { content: `ℹ️ Use este comando no canal <#${canalPermitido}>.`, flags: 64 }
  }
  const opts: Record<string, any> = {}
  for (const o of interaction.data?.options || []) opts[o.name] = o.value
  try {
    switch (interaction.data.name) {
      case 'ponto-hoje': return await pontoHoje(supabase, opts)
      case 'atrasos': return await atrasos(supabase, opts)
      case 'ranking-atrasos': return await ranking(supabase, opts)
      case 'atrasos-colaborador': return await atrasosColaborador(supabase, opts)
      case 'ponto': return await pontoColaborador(supabase, opts)
    }
  } catch (err: any) {
    console.error('[Ponto]', err)
    return { content: `❌ Erro ao buscar o relatório: ${err.message}`, flags: 64 }
  }
  return { content: '❌ Comando desconhecido.', flags: 64 }
}
