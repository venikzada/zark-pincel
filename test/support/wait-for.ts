/**
 * Espera por CONDIÇÃO, com timeout de segurança — nunca um `sleep` fixo como
 * única garantia. Usado pelo teste de aceitação em Chrome real, onde "tempo
 * suficiente" na máquina de quem escreveu o teste não é garantia nenhuma na
 * máquina de quem só vai rodar.
 */

export interface WaitForOptions {
  timeoutMs?: number
  intervalMs?: number
  message?: string
}

/**
 * Repete `condition()` até ela devolver um valor truthy, ou estoura com
 * `message` depois de `timeoutMs`. `condition` pode ser síncrona ou
 * assíncrona (ex.: uma chamada de rede pro Chrome via CDP).
 */
export async function waitFor<T>(
  condition: () => Promise<T | null | undefined | false> | T | null | undefined | false,
  opts: WaitForOptions = {},
): Promise<T> {
  const { timeoutMs = 10_000, intervalMs = 50, message = 'condição não satisfeita dentro do tempo limite' } = opts
  const limite = Date.now() + timeoutMs

  for (;;) {
    const valor = await condition()
    if (valor) return valor
    if (Date.now() > limite) throw new Error(message)
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
}
