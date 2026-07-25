import { activeMedia, resolveGoverning } from './cascade.js'
import type { StampedRule } from '../server/stamp.js'

const CLASSES_INTERNAS = /^zk-/

/**
 * Só é editável o que existe no arquivo fonte. Elemento criado por JavaScript
 * não tem data-zk-id, logo não tem onde ser gravado — e nós dizemos isso na cara
 * do usuário em vez de fingir que funcionou.
 */
export function selecionavel(el: Element): { ok: true } | { ok: false; motivo: string } {
  return el.hasAttribute('data-zk-id')
    ? { ok: true }
    : { ok: false, motivo: 'Este elemento foi criado por JavaScript e não existe no arquivo. Não há onde gravar a edição.' }
}

/** Se o candidato ocupa mais de 40% do viewport, ele é container: desce para o filho. */
export function escolherAlvo(el: Element, viewportArea: number, ponto?: { x: number; y: number }): Element {
  let atual = el
  for (let i = 0; i < 4; i++) {
    const r = atual.getBoundingClientRect()
    if (r.width * r.height <= viewportArea * 0.4) break

    const carimbados = [...atual.children].filter(c => c.hasAttribute('data-zk-id'))
    if (carimbados.length === 0) break

    // Desce só para o filho SOB O CURSOR. Sem ponto, ou sem filho no ponto,
    // para no atual — pegar um irmão arbitrário selecionaria o elemento errado.
    const filho = ponto
      ? carimbados.find(c => {
          const b = c.getBoundingClientRect()
          return ponto.x >= b.left && ponto.x <= b.right && ponto.y >= b.top && ponto.y <= b.bottom
        })
      : undefined

    if (!filho) break
    atual = filho
  }
  return atual
}

/** Seletor estável para o elemento: id > classes do autor > tag. */
export function seletorDe(el: Element): string {
  if (el.id) return `#${el.id}`

  const classes = [...el.classList].filter(c => !CLASSES_INTERNAS.test(c))
  if (classes.length) return classes.map(c => `.${c}`).join('')

  return el.tagName.toLowerCase()
}

/** Monta a UI dentro do shadow root. Chamado só no navegador. */
export function montarOverlay(root: ShadowRoot, enviar: (m: unknown) => void): void {
  const rules = (window as unknown as { __ZK_RULES: StampedRule[] }).__ZK_RULES
  const sha = (window as unknown as { __ZK_SHA: string }).__ZK_SHA

  const style = document.createElement('style')
  style.textContent = `
    .contorno { position: fixed; pointer-events: none; border: 2px solid #F56F10; z-index: 2147483647; }
    .painel { position: fixed; right: 16px; bottom: 16px; background: #16130f; color: #f6f2ec;
              font: 13px/1.4 ui-monospace, monospace; padding: 12px 14px; border-radius: 10px;
              border: 1px solid rgba(246,242,236,.16); min-width: 260px; }
    .painel b { color: #F56F10; }
    .aviso { color: #ffb37a; }
    button { background: #F56F10; color: #16130f; border: 0; border-radius: 6px;
             padding: 6px 10px; font: inherit; font-weight: 600; cursor: pointer; }
  `
  const contorno = document.createElement('div')
  contorno.className = 'contorno'
  contorno.style.display = 'none'

  const painel = document.createElement('div')
  painel.className = 'painel'
  painel.textContent = 'clique num elemento'

  root.append(style, contorno, painel)

  let alvo: Element | null = null

  document.addEventListener('mousemove', e => {
    const sob = document.elementFromPoint(e.clientX, e.clientY)
    if (!sob || root.contains(sob)) return
    const el = escolherAlvo(sob, window.innerWidth * window.innerHeight, { x: e.clientX, y: e.clientY })
    const r = el.getBoundingClientRect()
    Object.assign(contorno.style, {
      display: 'block', top: `${r.top}px`, left: `${r.left}px`,
      width: `${r.width}px`, height: `${r.height}px`,
    })
  })

  document.addEventListener('click', e => {
    const sob = document.elementFromPoint(e.clientX, e.clientY)
    if (!sob || root.contains(sob)) return
    e.preventDefault()
    e.stopPropagation()

    const el = escolherAlvo(sob, window.innerWidth * window.innerHeight, { x: e.clientX, y: e.clientY })
    const pode = selecionavel(el)
    if (!pode.ok) {
      painel.innerHTML = `<span class="aviso">${pode.motivo}</span>`
      alvo = null
      return
    }

    alvo = el
    const media = activeMedia(rules)
    const gov = resolveGoverning(el, 'font-size', rules, media)
    const atual = getComputedStyle(el).fontSize

    painel.innerHTML = `
      <div><b>${seletorDe(el)}</b></div>
      <div>font-size: ${atual}</div>
      <div>regra: ${gov ? gov.selector : '(nenhuma — vai criar)'}</div>
      <div>${media ? `● ${media}` : '● desktop (regra base)'}</div>
      <div style="margin-top:8px"><button id="menos">A−</button> <button id="mais">A+</button></div>`

    const passo = (delta: number) => () => {
      if (!alvo) return
      const px = Math.round(parseFloat(getComputedStyle(alvo).fontSize) + delta)
      enviar({
        type: 'patch', sha,
        req: {
          selector: gov?.selector ?? seletorDe(alvo),
          prop: 'font-size',
          value: `${px}px`,
          media,
          targetSelector: gov?.selector ?? seletorDe(alvo),
        },
      })
    }
    root.getElementById?.('mais')?.addEventListener('click', passo(2))
    root.getElementById?.('menos')?.addEventListener('click', passo(-2))
  }, true)
}
