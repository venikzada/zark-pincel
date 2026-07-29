/**
 * Rola a página real (não happy-dom) até um elemento ficar CLICÁVEL de
 * verdade — condição necessária pro teste de aceitação em Chrome, onde
 * `Input.dispatchMouseEvent` manda coordenadas de viewport: um elemento fora
 * da dobra nunca recebe o clique, mesmo que exista no DOM.
 *
 * A landing usa `html { scroll-behavior: smooth }`, então um `scrollIntoView`
 * cru não termina no instante em que a chamada retorna — por isso a rolagem
 * suave é desligada antes, e a espera é por CONDIÇÃO (rect dentro da
 * viewport + `elementFromPoint` no centro batendo no próprio elemento ou
 * descendente dele), nunca por um `sleep` fixo.
 *
 * A landing também usa `IntersectionObserver` na classe `.reveal`: o
 * elemento pode continuar com `opacity: 0` por causa da transição de
 * revelação mesmo depois de estar geometricamente na viewport. Isso NÃO
 * impede o clique (o Chrome despacha eventos de mouse por coordenada,
 * `opacity` não bloqueia hit-testing) — só a opacidade zero bloquearia se
 * fosse `visibility: hidden`/`display: none`/`pointer-events: none`, que a
 * `.reveal` não usa. Por isso esta função nunca espera por opacidade.
 */
import { evaluate, type CdpConnection } from './cdp.js'
import { waitFor } from './wait-for.js'

export async function scrollIntoViewAndSettle(
  cdp: CdpConnection,
  seletor: string,
  opts: { timeoutMs?: number } = {},
): Promise<void> {
  const seletorJson = JSON.stringify(seletor)

  await evaluate(cdp, `
    (() => {
      document.documentElement.style.scrollBehavior = 'auto';
      const el = document.querySelector(${seletorJson});
      if (el) el.scrollIntoView({ block: 'center', inline: 'center' });
    })()
  `)

  await waitFor(
    () => evaluate<boolean>(cdp, `
      (() => {
        const el = document.querySelector(${seletorJson});
        if (!el) return false;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return false;
        const dentroDaViewport =
          r.top >= 0 && r.left >= 0 &&
          r.bottom <= window.innerHeight && r.right <= window.innerWidth;
        if (!dentroDaViewport) return false;
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        const noPonto = document.elementFromPoint(cx, cy);
        return !!(noPonto && (noPonto === el || el.contains(noPonto)));
      })()
    `),
    {
      timeoutMs: opts.timeoutMs ?? 10_000,
      message: `scrollIntoViewAndSettle: "${seletor}" nunca ficou dentro da viewport e clicável (elementFromPoint bateu noutro elemento) a tempo`,
    },
  )
}
