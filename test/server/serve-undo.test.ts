import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { serve, type PincelServer } from '../../src/server/serve.js'

const HTML = `<!doctype html>
<html><head><style>
.titulo { font-size: 20px; }
</style></head>
<body><h1 class="titulo">Oi</h1></body></html>
`

let servidor: PincelServer | null = null
let dir = ''

afterEach(async () => {
  await servidor?.close()
  servidor = null
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = ''
})

async function abrir(): Promise<{ ws: WebSocket; arquivo: string }> {
  dir = mkdtempSync(join(tmpdir(), 'pincel-undo-'))
  const arquivo = join(dir, 'index.html')
  writeFileSync(arquivo, HTML, 'utf8')
  servidor = await serve({ file: arquivo, overlayScript: '', useGit: false })
  const ws = new WebSocket(`ws://127.0.0.1:${servidor.port}`)
  await new Promise(res => ws.once('open', res))
  return { ws, arquivo }
}

/** Manda uma mensagem e resolve com a PRÓXIMA resposta do servidor. */
function trocar(ws: WebSocket, msg: unknown): Promise<Record<string, unknown>> {
  return new Promise(res => {
    ws.once('message', raw => res(JSON.parse(String(raw)) as Record<string, unknown>))
    ws.send(JSON.stringify(msg))
  })
}

const editar = (sha: string, value: string) => ({
  type: 'patch',
  sha,
  req: {
    kind: 'style', selector: '.titulo', prop: 'font-size',
    value, media: null, targetSelector: '.titulo', zkId: 1,
  },
})

/** O sha atual vem do próprio servidor — nunca recalculado aqui, senão o teste duplica a implementação. */
const shaAtual = async (): Promise<string> => {
  const r = await fetch(`http://127.0.0.1:${servidor!.port}/__zk/state`)
  return ((await r.json()) as { sha: string }).sha
}

describe('o servidor empilha cada gravação', () => {
  it('a primeira gravação faz podeDesfazer virar true', async () => {
    const { ws } = await abrir()
    const ok = await trocar(ws, editar(await shaAtual(), '30px'))

    expect(ok.type).toBe('ok')
    expect(ok.podeDesfazer).toBe(true)
    ws.close()
  })

  it('plural: DUAS gravações seguidas continuam empilhando, e o disco reflete a última', async () => {
    const { ws, arquivo } = await abrir()

    const um = await trocar(ws, editar(await shaAtual(), '30px'))
    expect(um.type).toBe('ok')
    const dois = await trocar(ws, editar(um.sha as string, '40px'))

    expect(dois.type).toBe('ok')
    expect(dois.podeDesfazer).toBe(true)
    expect(readFileSync(arquivo, 'utf8')).toContain('font-size: 40px')
    ws.close()
  })

})

describe('desfazer e refazer', () => {
  it('desfazer devolve o arquivo ao byte anterior — comparação do conteúdo INTEGRAL', async () => {
    const { ws, arquivo } = await abrir()
    const original = readFileSync(arquivo, 'utf8')
    const estado = await fetch(`http://127.0.0.1:${servidor!.port}/__zk/state`).then(r => r.json()) as { sha: string }

    const ok = await trocar(ws, editar(estado.sha, '30px'))
    expect(ok.type).toBe('ok')
    expect(readFileSync(arquivo, 'utf8')).not.toBe(original)

    const desfeito = await trocar(ws, { type: 'undo' })
    expect(desfeito.type).toBe('undo-ok')
    expect(readFileSync(arquivo, 'utf8')).toBe(original)   // INTEGRAL, não trecho
    expect(desfeito.podeDesfazer).toBe(false)
    expect(desfeito.podeRefazer).toBe(true)
    ws.close()
  })

  it('CINCO edições e cinco desfazer devolvem o arquivo ao estado inicial da sessão', async () => {
    const { ws, arquivo } = await abrir()
    const original = readFileSync(arquivo, 'utf8')
    let sha = ((await fetch(`http://127.0.0.1:${servidor!.port}/__zk/state`).then(r => r.json())) as { sha: string }).sha

    for (const px of ['22px', '24px', '26px', '28px', '30px']) {
      const r = await trocar(ws, editar(sha, px))
      expect(r.type).toBe('ok')
      sha = r.sha as string
    }
    expect(readFileSync(arquivo, 'utf8')).toContain('font-size: 30px')

    for (let i = 0; i < 5; i++) {
      const r = await trocar(ws, { type: 'undo' })
      expect(r.type).toBe('undo-ok')
    }
    expect(readFileSync(arquivo, 'utf8')).toBe(original)

    const nada = await trocar(ws, { type: 'undo' })
    expect(nada.type).toBe('undo-vazio')
    ws.close()
  })

  it('refazer volta a edição, e uma edição NOVA depois de desfazer torna o refazer impossível', async () => {
    const { ws, arquivo } = await abrir()
    let sha = ((await fetch(`http://127.0.0.1:${servidor!.port}/__zk/state`).then(r => r.json())) as { sha: string }).sha

    const um = await trocar(ws, editar(sha, '30px'))
    sha = um.sha as string
    const desfeito = await trocar(ws, { type: 'undo' })
    sha = desfeito.sha as string

    const refeito = await trocar(ws, { type: 'redo' })
    expect(refeito.type).toBe('undo-ok')
    expect(readFileSync(arquivo, 'utf8')).toContain('font-size: 30px')
    sha = refeito.sha as string

    // desfaz de novo e então edita: o passo à frente tem que sumir
    const desfeito2 = await trocar(ws, { type: 'undo' })
    sha = desfeito2.sha as string
    const nova = await trocar(ws, editar(sha, '99px'))
    expect(nova.type).toBe('ok')

    const semRefazer = await trocar(ws, { type: 'redo' })
    expect(semRefazer.type).toBe('undo-vazio')
    ws.close()
  })

  it('arquivo mudado POR FORA: desfazer recusa e não toca no arquivo', async () => {
    const { ws, arquivo } = await abrir()
    let sha = ((await fetch(`http://127.0.0.1:${servidor!.port}/__zk/state`).then(r => r.json())) as { sha: string }).sha

    const ok = await trocar(ws, editar(sha, '30px'))
    expect(ok.type).toBe('ok')

    // um agente de IA reescreve o arquivo entre a edição e o desfazer
    const porFora = readFileSync(arquivo, 'utf8').replace('<body>', '<body><!-- mexido por fora -->')
    writeFileSync(arquivo, porFora, 'utf8')

    const recusado = await trocar(ws, { type: 'undo' })
    expect(recusado.type).toBe('undo-recusado')
    expect(String(recusado.motivo)).toMatch(/mudou fora/i)
    expect(readFileSync(arquivo, 'utf8')).toBe(porFora)   // intacto
    ws.close()
  })

  it('gravação recusada (sha errado) NÃO empilha — só o que foi ao disco vira passo', async () => {
    const { ws } = await abrir()

    const conflito = await trocar(ws, editar('sha-que-nao-existe', '30px'))
    expect(conflito.type).toBe('conflict')

    // se a recusa tivesse empilhado, este desfazer encontraria um passo
    const nada = await trocar(ws, { type: 'undo' })
    expect(nada.type).toBe('undo-vazio')
    ws.close()
  })

  it('recusar é ESTÁVEL: apertar desfazer DE NOVO não destrói o trabalho feito por fora', async () => {
    const { ws, arquivo } = await abrir()
    const sha = await shaAtual()

    const ok = await trocar(ws, editar(sha, '30px'))
    expect(ok.type).toBe('ok')

    // outro agente acrescenta trabalho ao arquivo
    const comTrabalhoExterno = readFileSync(arquivo, 'utf8')
      .replace('<body>', '<body>\n<p>trabalho de outro agente</p>')
    writeFileSync(arquivo, comTrabalhoExterno, 'utf8')

    const primeira = await trocar(ws, { type: 'undo' })
    expect(primeira.type).toBe('undo-recusado')
    expect(readFileSync(arquivo, 'utf8')).toContain('trabalho de outro agente')

    // a SEGUNDA tentativa também tem que recusar — recusar uma vez e destruir
    // na seguinte seria pior do que nunca ter recusado
    const segunda = await trocar(ws, { type: 'undo' })
    expect(segunda.type).toBe('undo-recusado')
    expect(readFileSync(arquivo, 'utf8')).toContain('trabalho de outro agente')
    ws.close()
  })

  it('redo recusado é ESTÁVEL: o passo não se perde — restaurar o arquivo faz o redo funcionar', async () => {
    const { ws, arquivo } = await abrir()
    const sha = await shaAtual()

    const editado = await trocar(ws, editar(sha, '30px'))
    expect(editado.type).toBe('ok')
    const desfeito = await trocar(ws, { type: 'undo' })
    expect(desfeito.type).toBe('undo-ok')
    const depoisDoUndo = readFileSync(arquivo, 'utf8')

    // outro agente mexe no arquivo enquanto o redo ainda está pendente
    const comTrabalhoExterno = depoisDoUndo.replace('<body>', '<body>\n<p>trabalho de outro agente</p>')
    writeFileSync(arquivo, comTrabalhoExterno, 'utf8')

    const recusado = await trocar(ws, { type: 'redo' })
    expect(recusado.type).toBe('undo-recusado')
    expect(readFileSync(arquivo, 'utf8')).toContain('trabalho de outro agente')

    // o usuário restaura o arquivo ao que o servidor esperava — o passo de
    // redo não pode ter sido perdido na recusa anterior
    writeFileSync(arquivo, depoisDoUndo, 'utf8')
    const agoraVai = await trocar(ws, { type: 'redo' })
    expect(agoraVai.type).toBe('undo-ok')
    expect(readFileSync(arquivo, 'utf8')).toContain('font-size: 30px')
    ws.close()
  })

  it('editar, mexer POR FORA, editar de novo (conflito) e então desfazer: o trabalho externo sobrevive', async () => {
    // Este é o caminho que entrava por outra porta: o `catch` do PATCH
    // recarregava `ctx` no conflito, e o desfazer — que confiava em `ctx.sha`
    // — encontrava os shas batendo e SOBRESCREVIA o trabalho do outro agente
    // respondendo `undo-ok`. O sha esperado tem que sair do PRÓPRIO PASSO.
    const { ws, arquivo } = await abrir()

    const ok = await trocar(ws, editar(await shaAtual(), '30px'))
    expect(ok.type).toBe('ok')

    // um agente de IA acrescenta trabalho ao arquivo, por fora
    const comTrabalhoExterno = readFileSync(arquivo, 'utf8')
      .replace('<body>', '<body>\n<p>trabalho de outro agente</p>')
    writeFileSync(arquivo, comTrabalhoExterno, 'utf8')

    // o usuário edita de novo: o servidor recusa por conflito
    const conflito = await trocar(ws, editar(ok.sha as string, '40px'))
    expect(conflito.type).toBe('conflict')

    // e AGORA aperta Ctrl+Z — o passo empilhado não corresponde mais ao disco
    const desfazer = await trocar(ws, { type: 'undo' })
    expect(desfazer.type).toBe('undo-recusado')
    expect(readFileSync(arquivo, 'utf8')).toContain('trabalho de outro agente')
    expect(readFileSync(arquivo, 'utf8')).toBe(comTrabalhoExterno)
    ws.close()
  })

  it('a pilha sobrevive à RECONEXÃO: desfazer duas edições por um WebSocket novo', async () => {
    // Em produção o cliente faz `location.reload()` a cada `undo-ok`, então o
    // segundo Ctrl+Z SEMPRE chega por uma conexão nova. A pilha mora no
    // closure de serve(), não por conexão — é isto que fixa essa suposição.
    const { ws, arquivo } = await abrir()
    const original = readFileSync(arquivo, 'utf8')

    const um = await trocar(ws, editar(await shaAtual(), '30px'))
    expect(um.type).toBe('ok')
    const dois = await trocar(ws, editar(um.sha as string, '40px'))
    expect(dois.type).toBe('ok')

    ws.close()
    await new Promise(res => ws.once('close', res))

    const novo = new WebSocket(`ws://127.0.0.1:${servidor!.port}`)
    await new Promise(res => novo.once('open', res))

    const primeiro = await trocar(novo, { type: 'undo' })
    expect(primeiro.type).toBe('undo-ok')
    const segundo = await trocar(novo, { type: 'undo' })
    expect(segundo.type).toBe('undo-ok')

    expect(readFileSync(arquivo, 'utf8')).toBe(original)
    novo.close()
  })

  it('desfazer uma edição de TEXTO devolve o texto anterior — não só estilo', async () => {
    const { ws, arquivo } = await abrir()
    const original = readFileSync(arquivo, 'utf8')

    const ok = await trocar(ws, {
      type: 'patch',
      sha: await shaAtual(),
      req: { kind: 'text', zkId: 0, texto: 'Tchau' },
    })
    expect(ok.type).toBe('ok')
    expect(readFileSync(arquivo, 'utf8')).toContain('Tchau')

    const desfeito = await trocar(ws, { type: 'undo' })
    expect(desfeito.type).toBe('undo-ok')
    expect(readFileSync(arquivo, 'utf8')).toBe(original)
    expect(readFileSync(arquivo, 'utf8')).toContain('>Oi<')
    ws.close()
  })

  it('depois de uma recusa, o passo NÃO foi perdido: recarregando o estado, desfazer volta a funcionar', async () => {
    const { ws, arquivo } = await abrir()
    let sha = ((await fetch(`http://127.0.0.1:${servidor!.port}/__zk/state`).then(r => r.json())) as { sha: string }).sha

    await trocar(ws, editar(sha, '30px'))
    const depoisDaEdicao = readFileSync(arquivo, 'utf8')

    const porFora = depoisDaEdicao.replace('<body>', '<body><!-- mexido -->')
    writeFileSync(arquivo, porFora, 'utf8')
    const recusado = await trocar(ws, { type: 'undo' })
    expect(recusado.type).toBe('undo-recusado')

    // o usuário desfaz a mexida externa e tenta de novo
    writeFileSync(arquivo, depoisDaEdicao, 'utf8')
    const agoraVai = await trocar(ws, { type: 'undo' })
    expect(agoraVai.type).toBe('undo-ok')
    ws.close()
  })
})
