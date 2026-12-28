// Captura o monitor da TV (Suporte e Prime) e os atendimentos com a tag do plantão.
// A função do Supabase salva no banco e envia por DM. O repositório é público: o link
// da TV vem de um secret e nada da tela é gravado em disco, artefato ou registro.
import { chromium } from 'playwright'
import { extrairMetricas, extrairMetricasTv } from './metricas.mjs'

const SETOR = 'https://signal-squad-ia-01.hostsoftcom.cloud/softcomhub/sectors/86e29f73-e6bd-4c01-81a7-17e73d602a7d'
const TAG = 'Plantão Noturno'
const FUNCAO = 'https://bzebborrqzvpdmvtieib.supabase.co/functions/v1/rotina-gestao-plantao-alertas'
const { SOFTCOMHUB_EMAIL, SOFTCOMHUB_SENHA, SOFTCOMHUB_TV_URL, ROTINA_PRINT_SEGREDO } = process.env

// À noite a fila é única (Suporte e Prime juntos), então só a TV do Suporte é capturada
const TODAS = ['tv-suporte', 'setor']
const pedidas = (process.env.TELAS || '').split(',').filter((t) => TODAS.includes(t))
const TELAS = pedidas.length ? pedidas : TODAS
const FORCAR = process.env.FORCAR === 'true'
const TENTATIVAS = 3

const capturas = []
let navegador
const falta = (tela) => TELAS.includes(tela) && !capturas.some((c) => c.tela === tela)
const esperar = (ms) => new Promise((ok) => setTimeout(ok, ms))

async function capturar(pagina, tela, dados, opcoes) {
  const imagem = await pagina.screenshot({ type: 'jpeg', quality: 80, ...opcoes })
  capturas.push({ tela, imagem: imagem.toString('base64'), ...dados })
}

// Só o nome do erro vai para o registro: a mensagem pode conter o link ou texto da tela
function falhou(telas, erro) {
  console.error(`Falhou: ${telas.join(', ')} (${erro.name}).`)
}

async function monitorDaTv() {
  const pagina = await navegador.newPage({ viewport: { width: 1600, height: 900 }, locale: 'pt-BR', timezoneId: 'America/Fortaleza' })
  await pagina.goto(SOFTCOMHUB_TV_URL, { waitUntil: 'domcontentloaded' })
  for (const [fila, tela] of [['Suporte', 'tv-suporte']]) {
    if (!falta(tela)) continue
    try {
      const titulo = pagina.locator('h1:visible', { hasText: new RegExp(`^${fila}$`) })
      await titulo.or(pagina.locator('h1:visible').first()).first().waitFor({ timeout: 30000 })
      // A TV alterna sozinha; avança até chegar na fila pedida
      for (let i = 0; i < 3 && !(await titulo.isVisible()); i++) {
        await pagina.getByRole('button', { name: 'Próximo painel' }).click()
        await pagina.waitForTimeout(1500)
      }
      await titulo.waitFor({ timeout: 5000 })
      // Os números aparecem como "—" enquanto carregam
      await pagina.waitForFunction(() => /Clientes no Fluxo\s+\d/i.test(document.body.innerText), null, { timeout: 30000 })
      await pagina.waitForTimeout(1000)
      const texto = await pagina.locator('body').innerText()
      await capturar(pagina, tela, { texto, metricas: extrairMetricasTv(texto) })
    } catch (erro) {
      falhou([tela], erro)
    }
  }
  await pagina.close()
}

async function atendimentosDoPlantao(ultima) {
  const pagina = await navegador.newPage({ viewport: { width: 1600, height: 2000 }, locale: 'pt-BR', timezoneId: 'America/Fortaleza' })
  await pagina.goto(SETOR, { waitUntil: 'domcontentloaded' })
  await pagina.fill('input[name="email"]', SOFTCOMHUB_EMAIL)
  await pagina.fill('input[name="password"]', SOFTCOMHUB_SENHA)
  await pagina.click('button[type="submit"]')
  await pagina.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 30000 })
  if (!pagina.url().startsWith(SETOR)) await pagina.goto(SETOR, { waitUntil: 'domcontentloaded' })

  await pagina.getByRole('combobox').filter({ hasText: 'Todas as tags' }).click({ timeout: 30000 })
  await pagina.getByRole('option', { name: TAG }).click()
  await pagina.waitForTimeout(5000) // a tela é atualizada ao vivo, então não há "rede ociosa" para esperar

  const texto = await pagina.locator('main').innerText()
  const metricas = extrairMetricas(texto)
  // Tela ainda sem números: tenta de novo; na última, guarda a imagem assim mesmo
  if (!ultima && Object.values(metricas.plantao).every((v) => v === null)) throw new Error('tela incompleta')
  await capturar(pagina, 'setor', { texto, metricas }, { fullPage: true })
}

for (let tentativa = 1; tentativa <= TENTATIVAS && TELAS.some(falta); tentativa++) {
  if (tentativa > 1) await esperar(tentativa * 5000)
  // Navegador novo a cada tentativa, para não herdar uma sessão travada
  try {
    navegador = await chromium.launch()
    if (falta('tv-suporte')) await monitorDaTv().catch((erro) => falhou(['tv'], erro))
    if (falta('setor')) await atendimentosDoPlantao(tentativa === TENTATIVAS).catch((erro) => falhou(['setor'], erro))
  } catch (erro) {
    falhou(TELAS.filter(falta), erro)
  } finally {
    await navegador?.close().catch(() => {})
  }
}

// O envio também é repetido; a função ignora o que já tiver sido salvo
async function enviar(corpo) {
  for (let tentativa = 1; tentativa <= 5; tentativa++) {
    try {
      const resposta = await fetch(FUNCAO, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-segredo': ROTINA_PRINT_SEGREDO },
        body: JSON.stringify({ ...corpo, forcar: corpo.forcar && tentativa === 1 }),
        signal: AbortSignal.timeout(90000),
      })
      const dados = await resposta.json().catch(() => ({}))
      console.log(`Envio ${tentativa}: ${resposta.status}.`)
      if (resposta.ok) return dados.dm !== false
    } catch (erro) {
      console.log(`Envio ${tentativa}: ${erro.name}.`)
    }
    await esperar(tentativa * 5000)
  }
  return false
}

const falhas = TELAS.filter(falta)
// Na repetição do envio não se força, para não duplicar o que a primeira já gravou
const enviado = await enviar({ capturas, falhas, forcar: FORCAR })
console.log(`${capturas.length} captura(s), ${falhas.length} falha(s), envio ${enviado ? 'ok' : 'com erro'}.`)
if (!enviado || falhas.length) process.exitCode = 1
