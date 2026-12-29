// Extrai os números do texto da tela. Campo que não for encontrado fica null;
// o texto completo é guardado junto, para reprocessar se a tela mudar.
export function extrairMetricas(texto) {
  const linhas = texto.split('\n').map((l) => l.trim()).filter(Boolean)
  const detalhe = linhas.findIndex((l) => l.toLowerCase() === 'monitoramento detalhado')
  const vizinha = (rotulo, passo, de = 0) => {
    const i = linhas.findIndex((l, n) => n >= de && l.toLowerCase() === rotulo.toLowerCase())
    return i < 0 ? null : linhas[i + passo] ?? null
  }
  const numero = (v) => (/^[\d.]+$/.test(v ?? '') ? Number(v.replaceAll('.', '')) : null)
  const segundos = (v) => (/^\d+:\d\d:\d\d$/.test(v ?? '') ? v.split(':').reduce((t, p) => t * 60 + Number(p), 0) : null)
  const doPlantao = (rotulo) => (detalhe < 0 ? null : numero(vizinha(rotulo, 1, detalhe)))

  return {
    geral: {
      na_fila: numero(vizinha('na fila', 1)),
      em_atendimento: numero(vizinha('em atendimento', 1)),
      finalizados_hoje: numero(vizinha('finalizados hoje', 1)),
      recebidos_hoje: numero(vizinha('tickets recebidos hoje', -1)),
      sla_em_risco: numero(vizinha('sla em risco', -1)),
      maior_espera_s: segundos(vizinha('maior espera atual', -1)),
      atendentes_online: numero(vizinha('online', -1)),
      atendentes_pausa: numero(vizinha('pausa', -1)),
      atendentes_offline: numero(vizinha('offline', -1)),
      tempo_medio_fila_s: segundos(vizinha('tempo méd. em fila', -1)),
      tempo_medio_resposta_s: segundos(vizinha('tempo méd. resposta', -1)),
      tempo_medio_primeira_resposta_s: segundos(vizinha('tempo méd. 1ª resp.', -1)),
      tempo_medio_resolucao_s: segundos(vizinha('tempo méd. resolução', -1)),
      tempo_medio_atendimento_s: segundos(vizinha('tempo méd. atendimento', -1)),
    },
    plantao: {
      em_andamento: doPlantao('atribuído/em andamento'),
      na_fila: doPlantao('fila de atendimento'),
      atendentes: doPlantao('atendentes'),
      nexus_ia: doPlantao('nexus ia'),
      limbo: doPlantao('limbo'),
    },
  }
}

// Tabela "Desempenho por atendente" do relatório: a primeira linha é o cabeçalho.
// Devolve null se a tabela não tiver as colunas esperadas
export function extrairDesempenho(linhas) {
  const [cabecalho = [], ...corpo] = linhas
  const colunas = ['Atendente', 'Atendidos', 'Finalizados', 'TMA', 'TPR'].map((c) => cabecalho.indexOf(c))
  if (colunas.includes(-1)) return null
  const numero = (v) => (/^\d+$/.test(v ?? '') ? Number(v) : null)
  // "1h 2min", "27min", "38s" → segundos; "—" → null
  const segundos = (v) => {
    const partes = [...String(v ?? '').matchAll(/(\d+)\s*(h|min|s)/g)]
    return partes.length ? partes.reduce((t, [, n, u]) => t + n * { h: 3600, min: 60, s: 1 }[u], 0) : null
  }
  return corpo
    .map((l) => colunas.map((i) => l[i]?.trim()))
    .filter(([nome]) => nome && !/^consolidado/i.test(nome))
    .map(([nome, atendidos, finalizados, tma, tpr]) => ({
      nome, atendidos: numero(atendidos), finalizados: numero(finalizados), tma_s: segundos(tma), tpr_s: segundos(tpr),
    }))
}

// Janela "Sem MDM" de um atendente: linhas [data e hora, ticket, cliente, motivo]. O relatório
// ignora o filtro de horário nessa lista, então aqui fica só o que foi encerrado entre início e fim
export function extrairSemMdm(linhas, inicio, fim) {
  return linhas.flatMap(([quando, ticket, cliente, motivo]) => {
    const hora = /(\d\d:\d\d)\s*$/.exec(quando ?? '')?.[1]
    return hora && hora >= inicio && hora <= fim ? [{ hora, ticket, cliente, motivo }] : []
  })
}

// Listas numeradas da TV: posição (01, 02…), nome, atendente (só quando há alguém com o
// cliente agora) e quantidade. `pular` são as linhas de subtítulo
function listaNumerada(linhas, titulo, pular = 0) {
  const inicio = linhas.findIndex((l) => l.toLowerCase() === titulo)
  const lista = []
  let i = inicio + 1 + pular
  while (inicio >= 0 && /^\d{2}$/.test(linhas[i] ?? '')) {
    const nome = linhas[i + 1]
    const atendente = /^\d+$/.test(linhas[i + 2] ?? '') ? null : linhas[i + 2]
    const posicao = atendente ? i + 3 : i + 2
    if (!/^\d+$/.test(linhas[posicao] ?? '')) break
    lista.push({ nome, ...(atendente && { atendente }), quantidade: Number(linhas[posicao]) })
    i = posicao + 1
  }
  return lista
}

// Mesma ideia para o monitor da TV (a visualização que estiver na tela)
export function extrairMetricasTv(texto) {
  const linhas = texto.split('\n').map((l) => l.trim()).filter(Boolean)
  const vizinha = (rotulo, passo, ultima = false) => {
    const igual = (l) => l.toLowerCase() === rotulo.toLowerCase()
    const i = ultima ? linhas.findLastIndex(igual) : linhas.findIndex(igual)
    return i < 0 ? null : linhas[i + passo] ?? null
  }
  const numero = (v) => (/^[\d.]+%?$/.test(v ?? '') ? Number(v.replace('%', '').replaceAll('.', '')) : null)
  const segundos = (v) => (/^\d+:\d\d:\d\d$/.test(v ?? '') ? v.split(':').reduce((t, p) => t * 60 + Number(p), 0) : null)

  return {
    clientes_no_fluxo: numero(vizinha('clientes no fluxo', 1)),
    na_fila: numero(vizinha('na fila', 1)),
    em_atendimento: numero(vizinha('em atendimento', 1)),
    resolucao_nexus_pct: numero(vizinha('resolução nexus', 1)),
    finalizados_hoje: numero(vizinha('finalizados hoje', 1)),
    fila_no_dia_pct: numero(vizinha('% de fila no dia', 1)),
    maior_espera_fila_s: segundos(vizinha('maior espera na fila', 1)),
    excedidos: numero(vizinha('excedidos', -1)),
    excedidos_por_atendente: listaNumerada(linhas, 'por colaborador'),
    // Clientes que mais voltaram hoje (a TV mostra só os primeiros da lista)
    rechamados: listaNumerada(linhas, 'rechamados', 1),
    em_encerramento: numero(vizinha('em encerramento', -1)),
    online: numero(vizinha('online', -1)),
    em_pausa: numero(vizinha('em pausa', -1)),
    offline: numero(vizinha('offline', -1)),
    tempo_fila_s: segundos(vizinha('em fila', 1)),
    tempo_resposta_equipe_s: segundos(vizinha('resposta da equipe', 1)),
    tempo_primeira_resposta_s: segundos(vizinha('1ª resposta', 1)),
    tempo_resolucao_s: segundos(vizinha('resolução', 1)),
    tempo_resposta_cliente_s: segundos(vizinha('resposta do cliente', 1)),
    tempo_atendimento_s: segundos(vizinha('em atendimento', 1, true)),
    tickets_recebidos: numero(vizinha('tickets recebidos', -1)),
    clientes_unicos: numero(vizinha('clientes únicos', -1)),
    filas_hoje: numero(vizinha('filas hoje', -1)),
    pico_em_fila: numero(vizinha('pico em fila', -1)),
    maior_espera_do_dia_s: segundos(vizinha('maior espera do dia', -1)),
  }
}
