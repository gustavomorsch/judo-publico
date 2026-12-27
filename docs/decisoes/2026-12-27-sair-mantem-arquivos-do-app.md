# FUN.4: o Sair mantém os arquivos do app

## Decisão

Em 27/12/2026, Gustavo decidiu que o Sair pode manter no aparelho os arquivos do app (só as telas, sem dado de aluno). O critério 4 do FUN.4 muda de "caches vazios" para "caches sem dado pessoal".

O Sair apaga IndexedDB, localStorage, sessionStorage e todos os caches, menos o de arquivos do app: `workbox-precache-v2-<origem>/`, comparado pelo nome inteiro. Se o Workbox mudar esse nome, o cache volta a ser apagado e o teste acusa.

## Motivo

- Apagar esse cache competia com o service worker, que podia gravá-lo de novo logo depois. O e2e de autenticação falhava de vez em quando.
- Depois de um Sair, o cache apagado não era refeito, e o app não abria mais sem rede até uma versão nova.
- Esperar a instalação terminar prendia o Sair pelo tempo do download, com os dados na tela.

O cache só recebe os arquivos listados no build (`globPatterns`, com `runtimeCaching` vazio). Os testes de Sair comparam o conteúdo de cada item com o arquivo do build, não só o nome.

## Limite

Testado só no Chromium. iPhone e Safari precisam de conferência num aparelho.
