// Recusa de um item de lote da fila com código e mensagem próprios (sem dado pessoal).
// Fica em lib para os blocos lançarem sem importar a camada do servidor.
export class RecusaItemFila extends Error {
  readonly codigo: string
  readonly mensagem: string

  constructor(codigo: string, mensagem: string) {
    super(mensagem)
    this.name = 'RecusaItemFila'
    this.codigo = codigo
    this.mensagem = mensagem
  }
}
