"""Gera os ícones PNG provisórios, sem depender de biblioteca de imagem."""
from pathlib import Path
import struct
import zlib


def png(tamanho: int) -> bytes:
    fundo = (23, 37, 84)
    claro = (255, 255, 255)
    linhas = []
    for y in range(tamanho):
        linha = bytearray([0])
        for x in range(tamanho):
            # Símbolo geométrico dentro da área segura do ícone maskable.
            marca = tamanho * 0.30 <= x < tamanho * 0.43 and tamanho * 0.28 <= y < tamanho * 0.72
            marca |= tamanho * 0.43 <= x < tamanho * 0.68 and tamanho * 0.28 <= y < tamanho * 0.41
            linha.extend(claro if marca else fundo)
        linhas.append(linha)

    def bloco(tipo: bytes, dados: bytes) -> bytes:
        return struct.pack('!I', len(dados)) + tipo + dados + struct.pack('!I', zlib.crc32(tipo + dados))

    return (b'\x89PNG\r\n\x1a\n' + bloco(b'IHDR', struct.pack('!2I5B', tamanho, tamanho, 8, 2, 0, 0, 0))
            + bloco(b'IDAT', zlib.compress(b''.join(linhas))) + bloco(b'IEND', b''))


if __name__ == '__main__':
    destino = Path(__file__).resolve().parents[1] / 'public' / 'icons'
    destino.mkdir(parents=True, exist_ok=True)
    for nome, tamanho in [('icone-192', 192), ('icone-512', 512), ('icone-maskable-512', 512)]:
        (destino / f'{nome}.png').write_bytes(png(tamanho))
