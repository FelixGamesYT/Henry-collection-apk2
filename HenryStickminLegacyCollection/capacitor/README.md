# Preparação para Capacitor e Compilação Android

Este guia documenta como empacotar o projeto **Henry Stickmin Legacy Collection — Mobile Web Edition** em um aplicativo Android usando **Capacitor**.

## Pré-requisitos
- Node.js (LTS) e `npm`
- JDK 17 (Temurin recomendado)
- Android Studio / Android SDK com Gradle compatível

## Passos para Integrar o Capacitor

1. Copie `capacitor/capacitor.config.json` para a raiz de `HenryStickminLegacyCollection/`.
2. Instale os pacotes oficiais do Capacitor na raiz do projeto web:
   ```bash
   npm install @capacitor/core @capacitor/cli @capacitor/android
   ```
3. Adicione a plataforma Android:
   ```bash
   npx cap add android
   ```
4. Sincronize os arquivos web (`index.html`, `css/`, `js/`, `assets/`, `ruffle/`) com o projeto Android:
   ```bash
   npx cap sync android
   ```
5. Abra no Android Studio ou compile via Gradle:
   ```bash
   npx cap open android
   # ou dentro de android/:
   ./gradlew assembleDebug
   ```

## Limitações Conhecidas no Android / WebView

- **Ruffle & WebAssembly**: O WebView do sistema Android precisa ser baseado no Chromium moderno com suporte a WebAssembly (`WebView` atualizado via Google Play). Dispositivos muito antigos podem apresentar lentidão em SWFs ActionScript 3 pesados.
- **Armazenamento (IndexedDB)**: O espaço disponível em WebView depende do espaço livre interno do aparelho; limpezas de dados do app removem arquivos salvos no IndexedDB.
- **Tela cheia (`Fullscreen API`)**: Alguns WebViews Android não permitem `requestFullscreen()` diretamente sem `WebChromeClient.onShowCustomView` ou modo imersivo nativo na `Activity`. O launcher trata rejeições sem travar.
- **Orientação**: Navegadores e WebViews podem bloquear `screen.orientation.lock()` fora de tela cheia; por isso o app exibe uma dica amigável sem forçar rotação quando bloqueada.

## Preparação para GitHub Actions
Para automatizar builds de APK no repositório `FelixGamesYT/Henry-collection-apk`, configure um workflow separado em `.github/workflows/build-apk.yml` usando Java 17, Gradle compatível com o AGP do projeto e assinatura de debug temporária.
