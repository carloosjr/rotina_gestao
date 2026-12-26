// Captura o monitor da TV (Suporte e Prime) e os atendimentos com a tag do plantão.
// A função do Supabase salva no banco e envia por DM. O repositório é público: o link
// da TV vem de um secret e nada da tela é gravado em disco, artefato ou registro.
import { chromium } from 'playwright'
import { extrairMetricas, extrairMetricasTv } from './metricas.mjs'

const SETOR = 'https://signal-squad-ia-01.hostsoftcom.cloud/softcomhub/sectors/86e29f73-e6bd-4c01-81a7-17e73d602a7d'
const TAG = 'Plantão · Suporte'
const FUNCAO = 'https://bzebborrqzvpdmvtieib.supabase.co/functions/v1/rotina-gestao-plantao-alertas'
const { SOFTCOMHUB_EMAIL, SOFTCOMHUB_SENHA, SOFTCOMHUB_TV_URL, ROTINA_PRINT_SEGREDO } = process.env

const capturas = []
const falhas = []
let navegador

async function capturar(pagina, tela, dados, opcoes) {
  const imagem = await pagina.screenshot({ type: 'jpeg', quality: 80, ...opcoes })
  capturas.push({ tela, imagem: imagem.toString('base64'), ...dados })
}

// Só o nome do erro vai para o registro: a mensagem pode conter o link ou texto da tela
function falhou(telas, erro) {
  falhas.push(...telas)
  console.error(`Falhou: ${telas.join(', ')} (${erro.name}).`)
}

async function monitorDaTv() {
  const pagina = await navegador.newPage({ viewport: { width: 1600, height: 900 }, locale: 'pt-BR', timezoneId: 'America/Fortaleza' })
  await pagina.goto(SOFTCOMHUB_TV_URL, { waitUntil: 'domcontentloaded' })
  for (const [fila, tela] of [['Suporte', 'tv-suporte'], ['Prime', 'tv-prime']]) {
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

async function atendimentosDoPlantao() {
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
  await capturar(pagina, 'setor', { texto, metricas: extrairMetricas(texto) }, { fullPage: true })
}

try {
  navegador = await chromium.launch()
  await monitorDaTv().catch((erro) => falhou(['tv-suporte', 'tv-prime'], erro))
  await atendimentosDoPlantao().catch((erro) => falhou(['setor'], erro))
} catch (erro) {
  falhou(['tv-suporte', 'tv-prime', 'setor'], erro)
} finally {
  await navegador?.close()
}

const resposta = await fetch(FUNCAO, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'x-segredo': ROTINA_PRINT_SEGREDO },
  body: JSON.stringify({ capturas, falhas }),
})
console.log(`${capturas.length} captura(s), ${falhas.length} falha(s), envio ${resposta.status}.`)
if (!resposta.ok || falhas.length) process.exitCode = 1
