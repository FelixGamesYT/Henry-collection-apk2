# Guia de Diagnóstico e Solução de Problemas

## 1. "Ruffle Web local não encontrado em ruffle/"
- **Causa:** A pasta `ruffle/` ainda não contém os arquivos oficiais do emulador (`ruffle.js` e arquivos `.wasm`), e não há Ruffle salvo no IndexedDB.
- **Solução:** Baixe o pacote *self-hosted* oficial em https://ruffle.rs/#downloads, extraia para `ruffle/` ou importe um `.zip` contendo a pasta `ruffle/` pela aba **Arquivos & ZIP**. Se estiver online, você também pode habilitar temporariamente o fallback opcional por CDN.

## 2. "Arquivo SWF ausente" ou "SWF inválido"
- **Causa:** Os arquivos `.swf` originais não estão inclusos por direitos autorais, ou o arquivo importado não começa com a assinatura Flash válida (`FWS`, `CWS` ou `ZWS`).
- **Solução:** Importe seus arquivos `.swf` legítimos pela aba **Arquivos & ZIP** ou pelo botão do card. Se o nome do arquivo for diferente dos 6 padrões (`flash_crossingthepit.swf`, `breakingthebank.swf`, `escapingtheprisongame.swf`, `stealingthediamondgame.swf`, `infiltratingtheairshipgame.swf`, `fleeing_the_complex.swf`), use a seção **Associação Manual de Arquivos**.

## 3. Erro de cota (`QuotaExceededError`) ou IndexedDB indisponível
- **Causa:** Navegação anônima/privada com bloqueio de IndexedDB ou armazenamento do dispositivo cheio.
- **Solução:** Libere espaço removendo arquivos não utilizados na aba **Arquivos & ZIP** ou abra o launcher em uma janela normal do navegador.

## 4. Tela cheia não ativa
- **Causa:** O navegador Android ou WebView bloqueou `requestFullscreen()` fora de gesto do usuário ou sem suporte nativo.
- **Solução:** Toque diretamente no botão **Tela Cheia** dentro do player; se persistir, gire o aparelho para modo paisagem.

## 5. Como enviar um relatório de bug (`.me`)
- Acesse a aba **Logs (.me)** ou clique em **Exportar logs** no player/cabeçalho.
- O arquivo `.me` gerado é texto legível (`timestamp | categoria | tipo | mensagem | jogo | detalhes`) e não contém senhas ou dados pessoais.
