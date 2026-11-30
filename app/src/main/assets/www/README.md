# Henry Stickmin Legacy Collection — Mobile Web Edition

Launcher mobile nostálgico inspirado nos portais Flash dos anos 2000, desenvolvido em **HTML5**, **CSS3** e **JavaScript puro**, otimizado para telas pequenas e touchscreen em celulares Android, com suporte ao **Ruffle Web local**, **IndexedDB**, importação segura de arquivos/ZIP, diagnóstico `.me` e preparação para **Capacitor**.

---

## 1. Objetivo do Projeto

Organizar e executar os seis jogos clássicos em formato `.swf` da coleção Henry Stickmin em um único launcher responsivo e mobile-first:

1. **Crossing the Pit** (`assets/games/flash_crossingthepit.swf`)
2. **Breaking the Bank** (`assets/games/breakingthebank.swf`)
3. **Escaping the Prison** (`assets/games/escapingtheprisongame.swf`)
4. **Stealing the Diamond** (`assets/games/stealingthediamondgame.swf`)
5. **Infiltrating the Airship** (`assets/games/infiltratingtheairshipgame.swf`)
6. **Fleeing the Complex** (`assets/games/fleeing_the_complex.swf`)

---

## 2. Estrutura de Arquivos

```text
HenryStickminLegacyCollection/
├── index.html
├── README.md
├── .gitignore
├── package.json
├── css/
│   └── style.css
├── js/
│   └── app.js
├── assets/
│   ├── images/
│   │   ├── crossing-the-pit.jpg
│   │   ├── breaking-the-bank.jpg
│   │   ├── escaping-the-prison.jpg
│   │   ├── stealing-the-diamond.jpg
│   │   ├── infiltrating-the-airship.jpg
│   │   └── fleeing-the-complex.jpg
│   └── games/
│       └── README.txt (local onde você coloca seus .swf reais)
├── ruffle/
│   └── README.txt (local onde você coloca os arquivos oficiais do Ruffle Web)
├── docs/
│   └── troubleshooting.md
└── capacitor/
    ├── capacitor.config.json
    └── README.md
```

---

## 3. Tecnologias Utilizadas

- **HTML5 & CSS3**: Layout mobile-first, `viewport-fit=cover`, `env(safe-area-inset-*)`, `overscroll-behavior: contain` e `touch-action: none` aplicados apenas à área do player.
- **JavaScript (ES6+)**: Sem frameworks pesados ou dependências de servidor backend.
- **Ruffle Web**: Prioriza carregamento local a partir da pasta `ruffle/` ou de arquivos importados no IndexedDB. CDN (`unpkg`) é apenas uma opção desligada por padrão.
- **IndexedDB**: Persistência binária local dos `.swf`, arquivos do Ruffle e capas personalizadas. `localStorage` guarda somente preferências leves (proporção e fallback opcional).
- **Motor ZIP Nativo (PKZIP em `js/app.js`)**: Leitura e criação de `.zip` localmente usando `CompressionStream` / `DecompressionStream` (`deflate-raw`) e CRC-32, com proteção contra *path traversal*, arquivos muito grandes e ZIPs malformados.

---

## 4. Como Executar

### Em navegador (desktop ou Android)
Sirva a pasta `HenryStickminLegacyCollection/` por qualquer servidor HTTP estático local (por exemplo `python3 -m http.server 8080` ou extensão Live Server).

> **Importante:** Abrir `index.html` diretamente via `file://` pode restringir `fetch()` e WebAssembly no navegador. Prefira sempre HTTP local (`http://localhost`) ou o wrapper Android/Capacitor.

### No Android (WebView nativo ou Capacitor)
O projeto também está integrado no wrapper Android (`app/`) para carregar os arquivos localmente via `https://appassets.androidplatform.net/` sem depender de internet.

---

## 5. Como Adicionar Ruffle Localmente

Por questões de licença e transparência, nenhuma cópia falsa ou incompleta do Ruffle é incluída. Para rodar localmente sem internet:

1. Baixe a versão oficial *self-hosted* do Ruffle Web em [ruffle.rs](https://ruffle.rs/#downloads).
2. Copie `ruffle.js`, os arquivos `.wasm` e chunks `.js` para a pasta `ruffle/`, **ou** importe um `.zip` contendo a pasta `ruffle/` pela aba **Arquivos & ZIP**.
3. O launcher detectará automaticamente `ruffle/ruffle.js` (pasta local ou IndexedDB).

---

## 6. Como Importar Jogos, Pasta Local, ZIP e Imagens

Na tela inicial, na aba **Arquivos & ZIP** ou ao tocar em um card com SWF ausente:

- **Selecionar Pasta com Jogos (Arquivo Legal)**: Escolha diretamente uma pasta do seu aparelho onde os seus arquivos `.swf` arquivados legalmente estejam salvos (assim como subpastas de imagens ou `ruffle/`). No app Android, usa o seletor nativo *Storage Access Framework* (`OpenDocumentTree`) sem solicitar permissões amplas de armazenamento; em navegadores Web compatíveis, utiliza `showDirectoryPicker` ou `webkitdirectory`.
- **Importar Pacote .ZIP**: Selecione um `.zip` contendo os `.swf`, imagens ou pasta `ruffle/`. Tudo é extraído localmente no navegador com verificação de assinatura `PK`, bloqueio de `..` (*path traversal*), limite por arquivo (`100 MB`) e verificação de cabeçalho SWF (`FWS`, `CWS`, `ZWS`).
- **Selecionar Arquivos Individuais/Múltiplos**: Escolha um ou vários `.swf`, `.jpg/.png/.webp`, `.js` ou `.wasm`.
- **Associação Automática e Manual**: Os seis nomes padrão são reconhecidos automaticamente. Arquivos com outros nomes aparecem na lista de **Associação Manual** para você vincular ao jogo desejado.
- **Substituir Capa**: Em qualquer card, toque no botão **Capa** para trocar a imagem localmente.

---

## 7. Player, Controles, Tela Cheia e Proporções

- **Voltar**: Encerra a instância do Ruffle e retorna ao catálogo.
- **Reiniciar**: Recria o player e recarrega o SWF do início.
- **Tela Cheia**: Usa a `Fullscreen API` do navegador; caso o dispositivo ou WebView bloqueie, uma mensagem clara informa a restrição sem simular sucesso.
- **Seletor de Proporção**:
  - **4:3 (Clássico)**: Mantém a proporção original de tela dos jogos Flash.
  - **16:9 (Widescreen)**: Ajusta o palco para proporção 16:9.
  - **Ajustar à tela**: Ocupa o maior espaço possível mantendo a proporção (`scale: "showAll"`, `forceScale: true`).
  - **Esticado (Sem tarjas)**: Configura `scale: "exactFit"`, `forceScale: true` e `letterbox: "off"` (além de ajuste CSS no palco) para preencher toda a tela. Nota: a aplicação dinâmica depende da versão do Ruffle carregada; caso uma versão futura altere `player.config`, o CSS garante preenchimento visual e o evento é registrado nos logs.

---

## 8. Armazenamento IndexedDB

- Todos os binários importados ficam no banco `HenryStickminLegacyDB`.
- O painel exibe a estimativa de uso via `navigator.storage.estimate()` quando suportada pelo navegador.
- A persistência depende das políticas do navegador/dispositivo (limpeza de dados do site ou falta de espaço pode remover arquivos em cache não persistente).
- Caso ocorra `QuotaExceededError`, o launcher exibe aviso claro para você remover arquivos antigos.

---

## 9. Logs de Diagnóstico (`.me`)

A aba **Logs (.me)** registra inicialização, navegação, abertura/reinício de jogos, mudanças de proporção, tentativas de tela cheia, importações, remoções, erros globais e eventos observáveis de toque/clique na área do player.

- **Formato legível**:
  `timestamp | categoria | tipo | mensagem | jogo | detalhes`
- **Limitação documentada**: Interações internas renderizadas dentro do canvas/Shadow DOM do Ruffle podem não ser capturadas diretamente pelo DOM externo; o launcher registra os eventos de ponteiro/toque observáveis no container do player.
- **Privacidade**: O arquivo `.me` é texto puro para diagnóstico (não criptografado) e nunca grava senhas, tokens ou credenciais.
- **Limites**: Máximo de `1000` eventos ou `512 KB` em memória, com botão **Exportar logs** e **Limpar logs**.

---

## 10. Preparação para Capacitor e Futuro APK

Consulte `capacitor/README.md` para o passo a passo completo de instalação do Capacitor, criação da plataforma Android, sincronização (`npx cap sync`), limitações de WebAssembly/Ruffle, armazenamento, tela cheia e orientação em dispositivos móveis, além da preparação para builds futuros via GitHub Actions.

---

## 11. Direitos Autorais e Responsabilidade

Este projeto **não redistribui nem baixa automaticamente** arquivos `.swf` protegidos por direitos autorais. Os caminhos configurados em `assets/games/` são referências para arquivos que o usuário possua legitimamente e forneça localmente. As imagens padrão dos cards foram geradas como arte original específica para este launcher e podem ser substituídas a qualquer momento pelo usuário.
