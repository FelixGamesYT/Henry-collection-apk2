/* ==========================================================================
   Henry Stickmin Legacy Collection — Mobile Web Edition
   Arquitetura modular em JavaScript puro (sem dependências externas obrigatórias):
   1. Catálogo oficial dos 6 jogos e caminhos padrão
   2. DiagnosticLogger (logs estruturados e exportação .me)
   3. AssetDatabase (persistência binária em IndexedDB + preferências em localStorage)
   4. ZipCodec (leitura segura anti path-traversal + geração de ZIP local)
   5. RuffleBridge (prioridade ruffle/ local -> IndexedDB -> CDN opcional)
   6. AppController (UI, player, proporções, tela cheia, associação manual/auto)
   ========================================================================== */

(() => {
  "use strict";

  const APP_VERSION = "1.0.0";
  const PREFS_KEY = "hslc_prefs_v1";
  const MAX_LOG_ENTRIES = 1000;
  const MAX_LOG_BYTES = 512 * 1024;
  const MAX_ZIP_FILE_BYTES = 100 * 1024 * 1024; // 100 MB por arquivo
  const MAX_ZIP_TOTAL_BYTES = 250 * 1024 * 1024; // 250 MB total extraído
  const MAX_ZIP_ENTRIES = 500;
  const RUFFLE_CDN_URL = "https://unpkg.com/@ruffle-rs/ruffle/ruffle.js";

  const ALLOWED_EXTENSIONS = new Set([
    ".swf",
    ".js",
    ".wasm",
    ".jpg",
    ".jpeg",
    ".png",
    ".webp",
    ".json",
    ".txt",
    ".md",
    ".css",
    ".html",
  ]);

  const GAMES_CATALOG = [
    {
      id: "crossing-the-pit",
      episode: "Prólogo",
      name: "Crossing the Pit",
      swfPath: "assets/games/flash_crossingthepit.swf",
      swfFileName: "flash_crossingthepit.swf",
      imagePath: "assets/images/crossing-the-pit.jpg",
      imageFileName: "crossing-the-pit.jpg",
      visualHint: "Stickman atravessando uma área com linhas de movimento",
      description:
        "O curta clássico que iniciou a saga: ajude o stickman a atravessar o abismo usando escolhas absurdas.",
    },
    {
      id: "breaking-the-bank",
      episode: "Episódio 1",
      name: "Breaking the Bank",
      swfPath: "assets/games/breakingthebank.swf",
      swfFileName: "breakingthebank.swf",
      imagePath: "assets/images/breaking-the-bank.jpg",
      imageFileName: "breaking-the-bank.jpg",
      visualHint: "Henry Stickmin com TNT",
      description:
        "Escolha como invadir o cofre no meio do deserto: explosivos, túnel, disfarce ou ideias nada convencionais.",
    },
    {
      id: "escaping-the-prison",
      episode: "Episódio 2",
      name: "Escaping the Prison",
      swfPath: "assets/games/escapingtheprisongame.swf",
      swfFileName: "escapingtheprisongame.swf",
      imagePath: "assets/images/escaping-the-prison.jpg",
      imageFileName: "escaping-the-prison.jpg",
      visualHint: "Henry com bolo em uma cela",
      description:
        "Preso após o assalto ao banco, Henry recebe um bolo misterioso com ferramentas para tentar fugir da prisão.",
    },
    {
      id: "stealing-the-diamond",
      episode: "Episódio 3",
      name: "Stealing the Diamond",
      swfPath: "assets/games/stealingthediamondgame.swf",
      swfFileName: "stealingthediamondgame.swf",
      imagePath: "assets/images/stealing-the-diamond.jpg",
      imageFileName: "stealing-the-diamond.jpg",
      visualHint: "Diamante azul em exposição",
      description:
        "O valioso Diamante Tunisiano está em exibição no museu. Planeje a invasão furtiva ou caótica.",
    },
    {
      id: "infiltrating-the-airship",
      episode: "Episódio 4",
      name: "Infiltrating the Airship",
      swfPath: "assets/games/infiltratingtheairshipgame.swf",
      swfFileName: "infiltratingtheairshipgame.swf",
      imagePath: "assets/images/infiltrating-the-airship.jpg",
      imageFileName: "infiltrating-the-airship.jpg",
      visualHint: "Dirigível vermelho",
      description:
        "Recrutado pelo governo para se infiltrar no dirigível vermelho do Clã Toppat e recuperar provas.",
    },
    {
      id: "fleeing-the-complex",
      episode: "Episódio 5",
      name: "Fleeing the Complex",
      swfPath: "assets/games/fleeing_the_complex.swf",
      swfFileName: "fleeing_the_complex.swf",
      imagePath: "assets/images/fleeing-the-complex.jpg",
      imageFileName: "fleeing-the-complex.jpg",
      visualHint: "Henry com bigode em ambiente nevado",
      description:
        "Capturado na fortaleza de segurança máxima The Wall na neve, busque aliados ou rotas improvisadas para escapar.",
    },
  ];

  /* ------------------------------------------------------------------------
     Utilitários seguros
     ------------------------------------------------------------------------ */
  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function getFileExtension(filename) {
    const clean = String(filename || "").toLowerCase().trim();
    const dotIdx = clean.lastIndexOf(".");
    return dotIdx >= 0 ? clean.slice(dotIdx) : "";
  }

  function sanitizeDisplayName(name) {
    return String(name || "").replace(/[\u0000-\u001f\u007f<>]/g, "");
  }

  function sanitizeZipEntryPath(rawPath) {
    if (typeof rawPath !== "string" || !rawPath.trim()) {
      return { ok: false, reason: "Caminho vazio no ZIP" };
    }
    if (rawPath.includes("\0")) {
      return { ok: false, reason: "Caractere nulo detectado no caminho" };
    }
    const normalizedSlashes = rawPath.replace(/\\/g, "/");
    if (normalizedSlashes.startsWith("/") || /^[a-zA-Z]:/.test(normalizedSlashes)) {
      return { ok: false, reason: "Caminho absoluto bloqueado por segurança" };
    }
    const segments = normalizedSlashes.split("/").filter((seg) => seg.length > 0 && seg !== ".");
    if (segments.length === 0) {
      return { ok: false, reason: "Entrada de diretório ignorada" };
    }
    for (const seg of segments) {
      if (seg === ".." || seg.includes("..")) {
        return { ok: false, reason: "Tentativa de path traversal ('..') bloqueada" };
      }
    }
    return { ok: true, path: segments.join("/") };
  }

  async function isValidSwfBlob(blob) {
    if (!blob || blob.size < 8) return false;
    try {
      const headerBuffer = await blob.slice(0, 4).arrayBuffer();
      const bytes = new Uint8Array(headerBuffer);
      // Assinaturas oficiais SWF: FWS (descomprimido), CWS (zlib), ZWS (LZMA)
      const sig = String.fromCharCode(bytes[0], bytes[1], bytes[2]);
      return sig === "FWS" || sig === "CWS" || sig === "ZWS";
    } catch {
      return false;
    }
  }

  function stripProjectPrefix(path) {
    const parts = path.split("/");
    if (parts[0] === "HenryStickminLegacyCollection" && parts.length > 1) {
      return parts.slice(1).join("/");
    }
    return path;
  }

  /* ------------------------------------------------------------------------
     1. DiagnosticLogger — Gravação estruturada e exportação .me
     ------------------------------------------------------------------------ */
  class DiagnosticLogger {
    constructor() {
      this.entries = [];
      this.totalBytes = 0;
      this.listeners = new Set();
      this.lastInteractionStamp = 0;
    }

    onChange(fn) {
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    }

    notify() {
      for (const fn of this.listeners) {
        try {
          fn(this.entries, this.totalBytes);
        } catch {
          // Evita recursão caso listener falhe
        }
      }
    }

    redactSensitive(text) {
      return String(text || "")
        .replace(/(password|senha|token|secret|apikey|api_key|authorization)\s*[:=]\s*\S+/gi, "$1=[REDACTED]")
        .replace(/[\r\n|]+/g, " ")
        .trim();
    }

    log(category, type, message, gameId = "-", details = "-") {
      const timestamp = new Date().toISOString();
      const safeCat = this.redactSensitive(category || "SYSTEM").toUpperCase();
      const safeType = this.redactSensitive(type || "INFO").toUpperCase();
      const safeMsg = this.redactSensitive(message || "");
      const safeGame = this.redactSensitive(gameId || "-");
      const safeDetails =
        typeof details === "object" && details !== null
          ? this.redactSensitive(JSON.stringify(details))
          : this.redactSensitive(details || "-");

      const formattedLine = `${timestamp} | ${safeCat} | ${safeType} | ${safeMsg} | ${safeGame} | ${safeDetails}`;
      const lineBytes = formattedLine.length + 1;

      this.entries.push({
        timestamp,
        category: safeCat,
        type: safeType,
        message: safeMsg,
        gameId: safeGame,
        details: safeDetails,
        line: formattedLine,
        bytes: lineBytes,
      });
      this.totalBytes += lineBytes;

      while (this.entries.length > MAX_LOG_ENTRIES || this.totalBytes > MAX_LOG_BYTES) {
        const removed = this.entries.shift();
        if (removed) this.totalBytes -= removed.bytes;
      }

      this.notify();
    }

    logPlayerInteraction(kind, gameId, info) {
      const now = Date.now();
      // Throttling leve para move/drag contínuo sem perder toques e cliques reais
      if (kind === "pointermove" && now - this.lastInteractionStamp < 400) {
        return;
      }
      this.lastInteractionStamp = now;
      this.log("PLAYER", "INTERACTION", `Interação observável: ${kind}`, gameId || "-", info);
    }

    clear() {
      this.entries = [];
      this.totalBytes = 0;
      this.log("LOGGER", "INFO", "Histórico de logs limpo pelo usuário", "-");
    }

    buildMeReport(meta) {
      const header = [
        "# Henry Stickmin Legacy Collection — Arquivo de Diagnóstico (.me)",
        `# Versão do Launcher: ${APP_VERSION}`,
        `# Gerado em: ${new Date().toISOString()}`,
        `# Formato das linhas: timestamp | categoria | tipo | mensagem | jogo | detalhes`,
        `# Aviso: arquivo de diagnóstico em texto legível (não criptografado). Dados sensíveis são omitidos.`,
        `# Observação Ruffle: eventos internos dentro de SWFs podem ser isolados pelo emulador.`,
        `# Navegador/UA: ${this.redactSensitive(navigator.userAgent)}`,
        `# Estado Ruffle: ${meta.ruffleStatus}`,
        `# Jogos disponíveis: ${meta.availableGames}/6`,
        `# Eventos registrados: ${this.entries.length} (${formatBytes(this.totalBytes)})`,
        "------------------------------------------------------------------------",
      ];
      const body = this.entries.map((e) => e.line);
      return [...header, ...body, ""].join("\n");
    }
  }

  /* ------------------------------------------------------------------------
     2. AssetDatabase — IndexedDB para arquivos binários + localStorage prefs
     ------------------------------------------------------------------------ */
  class AssetDatabase {
    constructor(logger) {
      this.logger = logger;
      this.dbName = "HenryStickminLegacyDB";
      this.storeName = "files";
      this.db = null;
      this.available = typeof indexedDB !== "undefined";
    }

    async init() {
      if (!this.available) {
        this.logger.log("STORAGE", "ERROR", "IndexedDB indisponível neste navegador", "-");
        return false;
      }
      if (this.db) return true;

      return new Promise((resolve) => {
        try {
          const req = indexedDB.open(this.dbName, 1);
          req.onupgradeneeded = (ev) => {
            const db = ev.target.result;
            if (!db.objectStoreNames.contains(this.storeName)) {
              db.createObjectStore(this.storeName, { keyPath: "path" });
            }
          };
          req.onsuccess = (ev) => {
            this.db = ev.target.result;
            this.db.onversionchange = () => {
              this.db?.close();
              this.db = null;
            };
            resolve(true);
          };
          req.onerror = () => {
            this.available = false;
            this.logger.log("STORAGE", "ERROR", "Falha ao abrir IndexedDB", "-", req.error?.message || "Erro desconhecido");
            resolve(false);
          };
        } catch (err) {
          this.available = false;
          this.logger.log("STORAGE", "ERROR", "Exceção ao inicializar IndexedDB", "-", err.message);
          resolve(false);
        }
      });
    }

    async putFile({ path, name, category, blob, gameId = null, source = "import" }) {
      const ok = await this.init();
      if (!ok) throw new Error("IndexedDB indisponível para salvar o arquivo.");

      const record = {
        path,
        name,
        category, // 'swf' | 'image' | 'ruffle'
        gameId,
        source,
        size: blob.size,
        mimeType: blob.type || "application/octet-stream",
        updatedAt: new Date().toISOString(),
        blob,
      };

      // Espelha opcionalmente no WebView Android se a ponte nativa estiver disponível
      await this.syncToAndroidBridgeIfPresent(path, blob);

      return new Promise((resolve, reject) => {
        const tx = this.db.transaction(this.storeName, "readwrite");
        const store = tx.objectStore(this.storeName);
        const req = store.put(record);
        req.onsuccess = () => resolve(record);
        req.onerror = () => {
          const err = req.error;
          if (err && err.name === "QuotaExceededError") {
            reject(new Error("Armazenamento local cheio (QuotaExceededError). Remova arquivos antigos para liberar espaço."));
          } else {
            reject(new Error(err?.message || "Erro ao gravar arquivo no IndexedDB."));
          }
        };
      });
    }

    async getFile(path) {
      const ok = await this.init();
      if (!ok) return null;
      return new Promise((resolve) => {
        try {
          const tx = this.db.transaction(this.storeName, "readonly");
          const store = tx.objectStore(this.storeName);
          const req = store.get(path);
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => {
            this.logger.log("STORAGE", "ERROR", "Falha ao ler arquivo do IndexedDB", "-", path);
            resolve(null);
          };
        } catch (err) {
          this.logger.log("STORAGE", "ERROR", "Exceção na leitura do IndexedDB", "-", err.message);
          resolve(null);
        }
      });
    }

    async listFiles() {
      const ok = await this.init();
      if (!ok) return [];
      return new Promise((resolve) => {
        try {
          const tx = this.db.transaction(this.storeName, "readonly");
          const store = tx.objectStore(this.storeName);
          const req = store.getAll();
          req.onsuccess = () => resolve(req.result || []);
          req.onerror = () => {
            this.logger.log("STORAGE", "ERROR", "Falha ao listar arquivos do IndexedDB", "-");
            resolve([]);
          };
        } catch {
          resolve([]);
        }
      });
    }

    async deleteFile(path) {
      const ok = await this.init();
      if (!ok) return false;
      if (window.AndroidBridge && typeof window.AndroidBridge.deleteOverrideFile === "function") {
        try {
          window.AndroidBridge.deleteOverrideFile(path);
        } catch {
          // Ignora se bridge não suportar
        }
      }
      return new Promise((resolve) => {
        try {
          const tx = this.db.transaction(this.storeName, "readwrite");
          const store = tx.objectStore(this.storeName);
          const req = store.delete(path);
          req.onsuccess = () => resolve(true);
          req.onerror = () => resolve(false);
        } catch {
          resolve(false);
        }
      });
    }

    async clearAll() {
      const ok = await this.init();
      if (!ok) return false;
      if (window.AndroidBridge && typeof window.AndroidBridge.clearAllOverrides === "function") {
        try {
          window.AndroidBridge.clearAllOverrides();
        } catch {
          // Ignora falha na bridge
        }
      }
      return new Promise((resolve) => {
        try {
          const tx = this.db.transaction(this.storeName, "readwrite");
          const store = tx.objectStore(this.storeName);
          const req = store.clear();
          req.onsuccess = () => resolve(true);
          req.onerror = () => resolve(false);
        } catch {
          resolve(false);
        }
      });
    }

    async estimateStorage() {
      if (navigator.storage && typeof navigator.storage.estimate === "function") {
        try {
          const est = await navigator.storage.estimate();
          return {
            supported: true,
            usage: est.usage || 0,
            quota: est.quota || 0,
          };
        } catch {
          return { supported: false };
        }
      }
      return { supported: false };
    }

    async syncToAndroidBridgeIfPresent(path, blob) {
      if (!window.AndroidBridge || typeof window.AndroidBridge.saveOverrideBase64 !== "function") {
        return;
      }
      // Envia em blocos base64 apenas para arquivos <= 45 MB para evitar estouro de memória JNI
      if (blob.size > 45 * 1024 * 1024) return;
      try {
        const buffer = await blob.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        const chunkSize = 16384;
        let binary = "";
        for (let i = 0; i < bytes.length; i += chunkSize) {
          binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
        }
        window.AndroidBridge.saveOverrideBase64(path, btoa(binary));
      } catch (err) {
        this.logger.log("ANDROID", "WARN", "Não foi possível espelhar arquivo no armazenamento nativo", "-", err.message);
      }
    }
  }

  /* ------------------------------------------------------------------------
     3. ZipCodec — Leitor e criador PKZIP nativo em JS (CRC-32 + DeflateRaw)
     Documentado: utiliza CompressionStream/DecompressionStream ('deflate-raw')
     com suporte a método STORE (0) e DEFLATE (8), e validação anti-traversal.
     ------------------------------------------------------------------------ */
  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      table[i] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  async function inflateRaw(compressedBytes) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("Este navegador não suporta DecompressionStream('deflate-raw') para extrair ZIP comprimido.");
    }
    const ds = new DecompressionStream("deflate-raw");
    const stream = new Blob([compressedBytes]).stream().pipeThrough(ds);
    const outBuffer = await new Response(stream).arrayBuffer();
    return new Uint8Array(outBuffer);
  }

  async function deflateRawIfSupported(rawBytes) {
    if (typeof CompressionStream === "undefined") {
      return { method: 0, data: rawBytes };
    }
    try {
      const cs = new CompressionStream("deflate-raw");
      const stream = new Blob([rawBytes]).stream().pipeThrough(cs);
      const outBuffer = await new Response(stream).arrayBuffer();
      const compressed = new Uint8Array(outBuffer);
      if (compressed.length < rawBytes.length) {
        return { method: 8, data: compressed };
      }
      return { method: 0, data: rawBytes };
    } catch {
      return { method: 0, data: rawBytes };
    }
  }

  const ZipCodec = {
    async parseZip(arrayBuffer, onProgress) {
      const bytes = new Uint8Array(arrayBuffer);
      const view = new DataView(arrayBuffer);
      if (bytes.length < 22) {
        throw new Error("Arquivo ZIP inválido ou truncado.");
      }

      // Localiza End of Central Directory (0x06054b50) nos últimos 65KB
      const minOffset = Math.max(0, bytes.length - 65557);
      let eocdOffset = -1;
      for (let i = bytes.length - 22; i >= minOffset; i--) {
        if (view.getUint32(i, true) === 0x06054b50) {
          eocdOffset = i;
          break;
        }
      }
      if (eocdOffset < 0) {
        throw new Error("Assinatura PKZIP (EOCD) não encontrada. O arquivo não é um ZIP válido.");
      }

      const totalEntries = view.getUint16(eocdOffset + 10, true);
      const cdOffset = view.getUint32(eocdOffset + 16, true);
      if (totalEntries > MAX_ZIP_ENTRIES) {
        throw new Error(`O ZIP contém ${totalEntries} entradas (limite de segurança: ${MAX_ZIP_ENTRIES}).`);
      }

      const decoder = new TextDecoder("utf-8", { fatal: false });
      const results = [];
      const rejected = [];
      let totalExtractedBytes = 0;
      let cursor = cdOffset;

      for (let idx = 0; idx < totalEntries; idx++) {
        if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== 0x02014b50) {
          throw new Error("Cabeçalho central do ZIP corrompido.");
        }

        const method = view.getUint16(cursor + 10, true);
        const compressedSize = view.getUint32(cursor + 20, true);
        const uncompressedSize = view.getUint32(cursor + 24, true);
        const nameLen = view.getUint16(cursor + 28, true);
        const extraLen = view.getUint16(cursor + 30, true);
        const commentLen = view.getUint16(cursor + 32, true);
        const localHeaderOffset = view.getUint32(cursor + 42, true);

        const rawName = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
        cursor += 46 + nameLen + extraLen + commentLen;

        if (rawName.endsWith("/")) continue; // Diretório

        const safeCheck = sanitizeZipEntryPath(rawName);
        if (!safeCheck.ok) {
          rejected.push({ name: sanitizeDisplayName(rawName), reason: safeCheck.reason });
          continue;
        }

        if (uncompressedSize > MAX_ZIP_FILE_BYTES) {
          rejected.push({
            name: safeCheck.path,
            reason: `Arquivo excede o limite de ${formatBytes(MAX_ZIP_FILE_BYTES)}`,
          });
          continue;
        }

        if (compressedSize > 0 && uncompressedSize / compressedSize > 200) {
          rejected.push({
            name: safeCheck.path,
            reason: "Taxa de compressão suspeita bloqueada por segurança",
          });
          continue;
        }

        if (totalExtractedBytes + uncompressedSize > MAX_ZIP_TOTAL_BYTES) {
          throw new Error(`Tamanho total extraído ultrapassa o limite seguro de ${formatBytes(MAX_ZIP_TOTAL_BYTES)}.`);
        }

        if (localHeaderOffset + 30 > bytes.length || view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
          rejected.push({ name: safeCheck.path, reason: "Cabeçalho local ZIP inválido" });
          continue;
        }

        const lNameLen = view.getUint16(localHeaderOffset + 26, true);
        const lExtraLen = view.getUint16(localHeaderOffset + 28, true);
        const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
        const dataEnd = dataStart + compressedSize;
        if (dataEnd > bytes.length) {
          rejected.push({ name: safeCheck.path, reason: "Dados comprimidos truncados" });
          continue;
        }

        const slice = bytes.subarray(dataStart, dataEnd);
        let outBytes;
        if (method === 0) {
          outBytes = slice;
        } else if (method === 8) {
          outBytes = await inflateRaw(slice);
        } else {
          rejected.push({ name: safeCheck.path, reason: `Método de compressão ZIP não suportado (${method})` });
          continue;
        }

        totalExtractedBytes += outBytes.byteLength;
        results.push({
          path: safeCheck.path,
          name: safeCheck.path.split("/").pop(),
          data: outBytes,
        });

        if (typeof onProgress === "function") {
          onProgress(Math.round(((idx + 1) / totalEntries) * 100), safeCheck.path);
        }
      }

      return { entries: results, rejected };
    },

    async buildZip(entries) {
      const encoder = new TextEncoder();
      const localParts = [];
      const centralParts = [];
      let offset = 0;

      for (const entry of entries) {
        const nameBytes = encoder.encode(entry.path);
        const rawBytes =
          entry.data instanceof Uint8Array
            ? entry.data
            : new Uint8Array(await new Blob([entry.data]).arrayBuffer());
        const checksum = crc32(rawBytes);
        const { method, data: payload } = await deflateRawIfSupported(rawBytes);

        // Local File Header (30 bytes)
        const lh = new ArrayBuffer(30 + nameBytes.length);
        const lv = new DataView(lh);
        lv.setUint32(0, 0x04034b50, true);
        lv.setUint16(4, 20, true); // version needed
        lv.setUint16(6, 0x0800, true); // UTF-8 flag
        lv.setUint16(8, method, true);
        lv.setUint16(10, 0, true);
        lv.setUint16(12, 0x5421, true);
        lv.setUint32(14, checksum, true);
        lv.setUint32(18, payload.length, true);
        lv.setUint32(22, rawBytes.length, true);
        lv.setUint16(26, nameBytes.length, true);
        lv.setUint16(28, 0, true);
        new Uint8Array(lh, 30).set(nameBytes);

        localParts.push(new Uint8Array(lh), payload);

        // Central Directory Header (46 bytes)
        const ch = new ArrayBuffer(46 + nameBytes.length);
        const cv = new DataView(ch);
        cv.setUint32(0, 0x02014b50, true);
        cv.setUint16(4, 20, true);
        cv.setUint16(6, 20, true);
        cv.setUint16(8, 0x0800, true);
        cv.setUint16(10, method, true);
        cv.setUint16(12, 0, true);
        cv.setUint16(14, 0x5421, true);
        cv.setUint32(16, checksum, true);
        cv.setUint32(20, payload.length, true);
        cv.setUint32(24, rawBytes.length, true);
        cv.setUint16(28, nameBytes.length, true);
        cv.setUint16(30, 0, true);
        cv.setUint16(32, 0, true);
        cv.setUint16(34, 0, true);
        cv.setUint16(36, 0, true);
        cv.setUint32(38, 0, true);
        cv.setUint32(42, offset, true);
        new Uint8Array(ch, 46).set(nameBytes);

        centralParts.push(new Uint8Array(ch));
        offset += 30 + nameBytes.length + payload.length;
      }

      const cdSize = centralParts.reduce((acc, part) => acc + part.length, 0);
      const eocd = new ArrayBuffer(22);
      const ev = new DataView(eocd);
      ev.setUint32(0, 0x06054b50, true);
      ev.setUint16(4, 0, true);
      ev.setUint16(6, 0, true);
      ev.setUint16(8, entries.length, true);
      ev.setUint16(10, entries.length, true);
      ev.setUint32(12, cdSize, true);
      ev.setUint32(16, offset, true);
      ev.setUint16(20, 0, true);

      return new Blob([...localParts, ...centralParts, new Uint8Array(eocd)], {
        type: "application/zip",
      });
    },
  };

  /* ------------------------------------------------------------------------
     4. RuffleBridge — Prioriza ruffle/ local -> IndexedDB -> CDN opcional
     ------------------------------------------------------------------------ */
  class RuffleBridge {
    constructor(db, logger) {
      this.db = db;
      this.logger = logger;
      this.mode = "checking"; // 'local' | 'indexeddb' | 'cdn' | 'missing'
      this.scriptLoaded = false;
      this.fetchPatched = false;
      this.activeBlobUrls = [];
    }

    installVirtualFetchInterceptor() {
      if (this.fetchPatched) return;
      this.fetchPatched = true;
      const originalFetch = window.fetch.bind(window);
      const dbRef = this.db;

      window.fetch = async (input, init) => {
        try {
          const rawUrl = typeof input === "string" ? input : input?.url || "";
          const resolved = new URL(rawUrl, window.location.href);
          const pathname = resolved.pathname.replace(/^\/+/, "");
          const match = pathname.match(/(ruffle\/[^?#]+|assets\/games\/[^?#]+)$/);
          if (match) {
            const virtualPath = match[1];
            const stored = await dbRef.getFile(virtualPath);
            if (stored && stored.blob) {
              const ext = getFileExtension(virtualPath);
              const mime =
                ext === ".wasm"
                  ? "application/wasm"
                  : ext === ".js"
                  ? "application/javascript"
                  : ext === ".swf"
                  ? "application/x-shockwave-flash"
                  : stored.mimeType || "application/octet-stream";
              return new Response(stored.blob, {
                status: 200,
                headers: { "Content-Type": mime },
              });
            }
          }
        } catch {
          // Segue para fetch padrão
        }
        return originalFetch(input, init);
      };
    }

    async checkAvailability(allowCdnFallback) {
      // 1) Tenta localizar ruffle/ruffle.js localmente na pasta ruffle/
      try {
        const res = await fetch("ruffle/ruffle.js", { cache: "no-store" });
        if (res.ok) {
          const text = await res.text();
          if (text.length > 200 && !text.trimStart().startsWith("<!DOCTYPE")) {
            this.mode = "local";
            return { available: true, mode: "local", label: "Ruffle Local (ruffle/)" };
          }
        }
      } catch {
        // Ignora e segue para IndexedDB
      }

      // 2) Tenta localizar ruffle/ruffle.js salvo no IndexedDB
      const storedRuffle = await this.db.getFile("ruffle/ruffle.js");
      if (storedRuffle && storedRuffle.blob && storedRuffle.blob.size > 200) {
        this.mode = "indexeddb";
        return { available: true, mode: "indexeddb", label: "Ruffle Importado (IndexedDB)" };
      }

      // 3) Fallback opcional por CDN somente se usuário ativou explicitamente
      if (allowCdnFallback) {
        this.mode = "cdn";
        return { available: true, mode: "cdn", label: "Ruffle CDN Opcional" };
      }

      this.mode = "missing";
      return { available: false, mode: "missing", label: "Ruffle Ausente" };
    }

    async ensureLoaded(allowCdnFallback) {
      if (window.RufflePlayer && typeof window.RufflePlayer.newest === "function") {
        this.scriptLoaded = true;
        return true;
      }

      const status = await this.checkAvailability(allowCdnFallback);
      if (!status.available) {
        throw new Error(
          "O motor Ruffle Web não foi encontrado na pasta local 'ruffle/' nem no armazenamento IndexedDB."
        );
      }

      this.installVirtualFetchInterceptor();

      let scriptSrc = "";
      let publicPath = "ruffle/";

      if (status.mode === "local") {
        scriptSrc = "ruffle/ruffle.js";
        publicPath = "ruffle/";
      } else if (status.mode === "indexeddb") {
        const stored = await this.db.getFile("ruffle/ruffle.js");
        if (!stored || !stored.blob) {
          throw new Error("Arquivo ruffle/ruffle.js corrompido ou ausente no IndexedDB.");
        }
        const jsBlob = new Blob([stored.blob], { type: "application/javascript" });
        scriptSrc = URL.createObjectURL(jsBlob);
        this.activeBlobUrls.push(scriptSrc);
        publicPath = new URL("ruffle/", window.location.href).href;
      } else if (status.mode === "cdn") {
        scriptSrc = RUFFLE_CDN_URL;
        publicPath = "https://unpkg.com/@ruffle-rs/ruffle/";
      }

      window.RufflePlayer = window.RufflePlayer || {};
      window.RufflePlayer.config = {
        publicPath,
        autoplay: "on",
        unmuteOverlay: "visible",
        splashScreen: false,
        warnOnUnsupportedContent: false,
        openUrlMode: "confirm",
      };

      await new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = scriptSrc;
        script.async = true;
        script.onload = () => {
          if (window.RufflePlayer && typeof window.RufflePlayer.newest === "function") {
            this.scriptLoaded = true;
            this.logger.log("RUFFLE", "INFO", `Ruffle inicializado com sucesso (${status.label})`, "-");
            resolve();
          } else {
            reject(new Error("O script do Ruffle carregou, mas a API window.RufflePlayer.newest não está disponível."));
          }
        };
        script.onerror = () => {
          reject(new Error(`Falha ao carregar o script Ruffle (${status.label}).`));
        };
        document.head.appendChild(script);
      });

      return true;
    }

    buildPlayerConfig(aspectMode) {
      const base = {
        autoplay: "on",
        unmuteOverlay: "visible",
        splashScreen: false,
        warnOnUnsupportedContent: false,
        openUrlMode: "confirm",
        letterbox: "on",
        scale: "showAll",
        forceScale: false,
      };

      if (aspectMode === "fit") {
        base.scale = "showAll";
        base.forceScale = true;
        base.letterbox = "on";
      } else if (aspectMode === "stretch") {
        base.scale = "exactFit";
        base.forceScale = true;
        base.letterbox = "off";
      } else {
        base.scale = "showAll";
        base.forceScale = false;
        base.letterbox = "on";
      }

      return base;
    }
  }

  /* ------------------------------------------------------------------------
     5. AppController — Controla estado, catálogo, player, arquivos e logs
     ------------------------------------------------------------------------ */
  class AppController {
    constructor() {
      this.logger = new DiagnosticLogger();
      this.db = new AssetDatabase(this.logger);
      this.ruffle = new RuffleBridge(this.db, this.logger);

      this.prefs = this.loadPrefs();
      this.gameStates = new Map(); // id -> { swfSource, swfBlobUrl, imageUrl, valid }
      this.pendingManualFiles = [];
      this.activeGame = null;
      this.activeRufflePlayer = null;
      this.activeSwfObjectUrl = null;
      this.modalTargetGameId = null;
      this.replaceImageGameId = null;
      this.logFilter = "ALL";
      this.orientationHintDismissed = false;
      this.isFullscreenActive = false;

      this.dom = {};
    }

    loadPrefs() {
      const defaults = { aspectRatio: "fit", cdnFallback: false };
      try {
        const raw = localStorage.getItem(PREFS_KEY);
        if (!raw) return defaults;
        return { ...defaults, ...JSON.parse(raw) };
      } catch {
        return defaults;
      }
    }

    savePrefs() {
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(this.prefs));
      } catch {
        // Ignora erro de localStorage em modo privado
      }
    }

    cacheDom() {
      const ids = [
        "app-shell",
        "badge-ruffle-status",
        "badge-games-count",
        "tab-catalog",
        "tab-files",
        "tab-logs",
        "global-alert-banner",
        "global-alert-title",
        "global-alert-message",
        "global-alert-actions",
        "view-catalog",
        "view-player",
        "view-files",
        "view-logs",
        "games-grid",
        "btn-hero-import-folder",
        "btn-hero-import-zip",
        "btn-hero-export-logs",
        "btn-hero-download-project",
        "btn-player-back",
        "btn-player-restart",
        "btn-player-fullscreen",
        "btn-player-export-logs",
        "player-game-title",
        "player-game-source",
        "select-aspect-ratio",
        "portrait-orientation-hint",
        "btn-dismiss-orientation-hint",
        "player-stage-wrapper",
        "player-stage",
        "ruffle-mount",
        "player-loading-overlay",
        "player-loading-text",
        "player-error-overlay",
        "player-error-title",
        "player-error-desc",
        "player-error-actions",
        "fullscreen-hud",
        "btn-fullscreen-hud-toggle",
        "fullscreen-hud-menu",
        "btn-hud-exit-fullscreen",
        "btn-hud-cycle-ratio",
        "btn-hud-restart",
        "btn-hud-back",
        "input-import-zip",
        "input-import-files",
        "input-import-folder",
        "tile-import-folder",
        "folder-support-note",
        "import-progress-box",
        "import-progress-label",
        "import-progress-percent",
        "import-progress-bar",
        "import-summary-box",
        "manual-association-panel",
        "manual-association-list",
        "stored-files-list",
        "storage-estimate-box",
        "btn-refresh-storage",
        "btn-clear-all-storage",
        "toggle-cdn-fallback",
        "btn-files-download-project",
        "btn-export-logs-main",
        "btn-clear-logs",
        "logs-stats-text",
        "logs-viewer",
        "quick-import-modal",
        "modal-title",
        "modal-desc",
        "modal-expected-path",
        "btn-close-modal",
        "input-modal-swf",
        "btn-modal-pick-folder",
        "btn-modal-go-files",
        "input-replace-card-image",
        "toast-container",
      ];
      for (const id of ids) {
        this.dom[id] = document.getElementById(id);
      }
    }

    async init() {
      this.cacheDom();
      this.bindGlobalErrorHandlers();
      this.bindEvents();

      this.logger.onChange(() => this.renderLogs());
      this.logger.log("LAUNCHER", "INFO", "Launcher inicializado", "-", { version: APP_VERSION });

      // Detecta suporte a seleção de pastas (Android SAF, File System Access API ou webkitdirectory)
      const folderInput = this.dom["input-import-folder"];
      const hasNativeFolder = Boolean(
        window.AndroidBridge &&
          typeof window.AndroidBridge.isNativeFolderPickerSupported === "function" &&
          window.AndroidBridge.isNativeFolderPickerSupported()
      );
      const hasShowDirectoryPicker = typeof window.showDirectoryPicker === "function";
      const hasWebkitDirectory = Boolean(folderInput && "webkitdirectory" in folderInput);

      if (hasNativeFolder) {
        this.dom["folder-support-note"].textContent =
          "Abre o seletor nativo do Android (SAF) para escolher sua pasta de jogos arquivados legalmente.";
      } else if (hasShowDirectoryPicker) {
        this.dom["folder-support-note"].textContent =
          "Escolha diretamente a pasta local onde seus arquivos .swf arquivados legalmente estão salvos.";
      } else if (!hasWebkitDirectory) {
        this.dom["tile-import-folder"].classList.add("is-disabled");
        if (folderInput) folderInput.disabled = true;
        this.dom["folder-support-note"].textContent =
          "Seleção de pastas não suportada neste navegador. Use Importar ZIP ou Selecionar Arquivos.";
      }

      this.dom["select-aspect-ratio"].value = this.prefs.aspectRatio;
      this.dom["toggle-cdn-fallback"].checked = Boolean(this.prefs.cdnFallback);
      this.applyAspectRatioClass(this.prefs.aspectRatio);

      await this.db.init();
      await this.refreshAllAssets();
      this.renderLogs();
    }

    bindGlobalErrorHandlers() {
      window.addEventListener("error", (ev) => {
        this.logger.log(
          "RUNTIME",
          "ERROR",
          ev.message || "Erro JavaScript não tratado",
          this.activeGame?.id || "-",
          `${ev.filename || ""}:${ev.lineno || 0}`
        );
      });

      window.addEventListener("unhandledrejection", (ev) => {
        const msg = ev.reason?.message || String(ev.reason || "Promise rejeitada");
        this.logger.log("RUNTIME", "ERROR", "Promessa não tratada", this.activeGame?.id || "-", msg);
      });
    }

    bindEvents() {
      // Navegação por abas
      document.querySelectorAll(".nav-tab").forEach((btn) => {
        btn.addEventListener("click", () => {
          this.switchView(btn.dataset.view);
        });
      });

      this.dom["btn-hero-import-folder"].addEventListener("click", () => {
        this.switchView("files");
        this.pickLegalArchiveFolder();
      });

      this.dom["btn-hero-import-zip"].addEventListener("click", () => {
        this.switchView("files");
        this.dom["input-import-zip"].click();
      });

      this.dom["btn-hero-export-logs"].addEventListener("click", () => this.exportLogs());
      this.dom["btn-player-export-logs"].addEventListener("click", () => this.exportLogs());
      this.dom["btn-export-logs-main"].addEventListener("click", () => this.exportLogs());

      this.dom["btn-hero-download-project"].addEventListener("click", () => this.downloadOrganizedProjectZip());
      this.dom["btn-files-download-project"].addEventListener("click", () => this.downloadOrganizedProjectZip());

      // Controles do Player
      this.dom["btn-player-back"].addEventListener("click", () => this.closePlayer());
      this.dom["btn-player-restart"].addEventListener("click", () => this.restartCurrentGame());
      this.dom["btn-player-fullscreen"].addEventListener("click", () => this.toggleFullscreen());
      this.dom["select-aspect-ratio"].addEventListener("change", (ev) => {
        this.changeAspectRatio(ev.target.value);
      });

      // Menu flutuante discreto em Tela Cheia
      this.dom["btn-fullscreen-hud-toggle"].addEventListener("click", () => {
        const menu = this.dom["fullscreen-hud-menu"];
        const willOpen = menu.classList.contains("hidden");
        menu.classList.toggle("hidden", !willOpen);
        this.dom["fullscreen-hud"].classList.toggle("is-open", willOpen);
      });
      this.dom["btn-hud-exit-fullscreen"].addEventListener("click", () => {
        this.closeFullscreenHudMenu();
        this.exitFullscreen();
      });
      this.dom["btn-hud-cycle-ratio"].addEventListener("click", () => {
        const order = ["fit", "stretch", "4:3", "16:9"];
        const next = order[(order.indexOf(this.prefs.aspectRatio) + 1) % order.length];
        this.dom["select-aspect-ratio"].value = next;
        this.changeAspectRatio(next);
      });
      this.dom["btn-hud-restart"].addEventListener("click", () => {
        this.closeFullscreenHudMenu();
        this.restartCurrentGame();
      });
      this.dom["btn-hud-back"].addEventListener("click", () => {
        this.closeFullscreenHudMenu();
        this.closePlayer();
      });

      this.dom["btn-dismiss-orientation-hint"].addEventListener("click", () => {
        this.orientationHintDismissed = true;
        this.dom["portrait-orientation-hint"].classList.add("hidden");
      });

      window.addEventListener("resize", () => this.updateOrientationHint());
      document.addEventListener("fullscreenchange", () => this.onFullscreenChanged());

      // Eventos observáveis de toque e clique no player
      const stage = this.dom["player-stage"];
      ["pointerdown", "pointerup", "click", "touchstart"].forEach((evName) => {
        stage.addEventListener(
          evName,
          (ev) => {
            if (!this.activeGame) return;
            const rect = stage.getBoundingClientRect();
            const relX = rect.width ? Math.round(((ev.clientX || 0) - rect.left) / rect.width * 100) : 0;
            const relY = rect.height ? Math.round(((ev.clientY || 0) - rect.top) / rect.height * 100) : 0;
            this.logger.logPlayerInteraction(evName, this.activeGame.id, `pos=${relX}%,${relY}%`);
          },
          { passive: true }
        );
      });

      // Importação de arquivos
      this.dom["input-import-zip"].addEventListener("change", async (ev) => {
        const file = ev.target.files?.[0];
        ev.target.value = "";
        if (file) await this.handleZipImport(file);
      });

      this.dom["input-import-files"].addEventListener("change", async (ev) => {
        const files = Array.from(ev.target.files || []);
        ev.target.value = "";
        if (files.length) await this.handleMultipleFilesImport(files, "arquivos");
      });

      this.dom["tile-import-folder"].addEventListener("click", () => {
        this.pickLegalArchiveFolder();
      });

      this.dom["input-import-folder"].addEventListener("change", async (ev) => {
        const files = Array.from(ev.target.files || []);
        ev.target.value = "";
        if (files.length) await this.handleMultipleFilesImport(files, "pasta-legal");
      });

      this.dom["btn-refresh-storage"].addEventListener("click", () => this.refreshStoredFilesPanel());
      this.dom["btn-clear-all-storage"].addEventListener("click", async () => {
        if (!confirm("Remover todos os jogos, imagens e arquivos do Ruffle salvos no IndexedDB?")) return;
        const ok = await this.db.clearAll();
        if (ok) {
          this.logger.log("STORAGE", "WARN", "Todo o armazenamento IndexedDB foi limpo pelo usuário", "-");
          this.showToast("Armazenamento local limpo com sucesso.");
          await this.refreshAllAssets();
        }
      });

      this.dom["toggle-cdn-fallback"].addEventListener("change", async (ev) => {
        this.prefs.cdnFallback = ev.target.checked;
        this.savePrefs();
        this.logger.log("RUFFLE", "INFO", `Fallback opcional CDN alterado para ${this.prefs.cdnFallback}`, "-");
        await this.refreshRuffleStatus();
      });

      // Logs
      this.dom["btn-clear-logs"].addEventListener("click", () => {
        this.logger.clear();
        this.showToast("Logs limpos.");
      });

      document.querySelectorAll(".filter-pill").forEach((pill) => {
        pill.addEventListener("click", () => {
          document.querySelectorAll(".filter-pill").forEach((p) => p.classList.remove("is-active"));
          pill.classList.add("is-active");
          this.logFilter = pill.dataset.filter;
          this.renderLogs();
        });
      });

      // Modal rápido
      this.dom["btn-close-modal"].addEventListener("click", () => this.closeQuickImportModal());
      this.dom["quick-import-modal"].addEventListener("click", (ev) => {
        if (ev.target === this.dom["quick-import-modal"]) this.closeQuickImportModal();
      });
      this.dom["btn-modal-pick-folder"].addEventListener("click", () => {
        this.closeQuickImportModal();
        this.switchView("files");
        this.pickLegalArchiveFolder();
      });
      this.dom["btn-modal-go-files"].addEventListener("click", () => {
        this.closeQuickImportModal();
        this.switchView("files");
      });
      this.dom["input-modal-swf"].addEventListener("change", async (ev) => {
        const file = ev.target.files?.[0];
        ev.target.value = "";
        if (file && this.modalTargetGameId) {
          await this.importSingleSwfForGame(file, this.modalTargetGameId);
          this.closeQuickImportModal();
        }
      });

      // Substituição de imagem de card
      this.dom["input-replace-card-image"].addEventListener("change", async (ev) => {
        const file = ev.target.files?.[0];
        ev.target.value = "";
        if (file && this.replaceImageGameId) {
          await this.importSingleImageForGame(file, this.replaceImageGameId);
          this.replaceImageGameId = null;
        }
      });
    }

    switchView(viewName) {
      if (viewName !== "player") {
        if (this.isFullscreenActive) {
          this.exitFullscreen();
        }
        if (this.activeGame) {
          this.teardownPlayerInstance();
        }
      }

      this.dom["app-shell"]?.classList.toggle("is-player-active", viewName === "player");

      ["catalog", "player", "files", "logs"].forEach((name) => {
        const el = this.dom[`view-${name}`];
        if (!el) return;
        const active = name === viewName;
        el.classList.toggle("hidden", !active);
        el.classList.toggle("is-active", active);
      });

      document.querySelectorAll(".nav-tab").forEach((tab) => {
        tab.classList.toggle("is-active", tab.dataset.view === viewName);
      });

      this.logger.log("NAVIGATION", "INFO", `Tela alterada para '${viewName}'`, this.activeGame?.id || "-");
      if (viewName === "files") {
        this.refreshStoredFilesPanel();
      }
    }

    showToast(message, isError = false) {
      const toast = document.createElement("div");
      toast.className = `toast${isError ? " is-error" : ""}`;
      toast.textContent = message;
      this.dom["toast-container"].appendChild(toast);
      setTimeout(() => {
        toast.remove();
      }, 3600);
    }

    /* ----------------------------------------------------------------------
       Verificação de disponibilidade (Ruffle, SWFs e Imagens)
       ---------------------------------------------------------------------- */
    async refreshAllAssets() {
      await this.refreshRuffleStatus();
      await this.refreshCatalogStates();
      await this.refreshStoredFilesPanel();
    }

    async refreshRuffleStatus() {
      const status = await this.ruffle.checkAvailability(this.prefs.cdnFallback);
      const pill = this.dom["badge-ruffle-status"];
      pill.textContent = status.label;
      pill.className = `status-pill ${
        status.available ? (status.mode === "cdn" ? "status-warn" : "status-ok") : "status-error"
      }`;

      const banner = this.dom["global-alert-banner"];
      const actions = this.dom["global-alert-actions"];
      actions.innerHTML = "";

      if (!status.available) {
        banner.classList.remove("hidden");
        this.dom["global-alert-title"].textContent = "Ruffle Web local não encontrado em ruffle/";
        this.dom["global-alert-message"].textContent =
          "Adicione os arquivos oficiais do Ruffle (ruffle.js e .wasm) na pasta ruffle/, importe um pacote .zip ou habilite o fallback opcional por CDN.";
        const importBtn = document.createElement("button");
        importBtn.type = "button";
        importBtn.className = "btn btn-primary btn-compact";
        importBtn.textContent = "Importar Ruffle / ZIP";
        importBtn.onclick = () => this.switchView("files");

        const cdnBtn = document.createElement("button");
        cdnBtn.type = "button";
        cdnBtn.className = "btn btn-outline btn-compact";
        cdnBtn.textContent = "Ativar CDN Opcional";
        cdnBtn.onclick = async () => {
          this.prefs.cdnFallback = true;
          this.savePrefs();
          this.dom["toggle-cdn-fallback"].checked = true;
          await this.refreshRuffleStatus();
          this.showToast("Fallback CDN ativado para quando não houver Ruffle local.");
        };

        actions.append(importBtn, cdnBtn);
      } else {
        banner.classList.add("hidden");
      }
    }

    async probeLocalSwf(path) {
      try {
        const res = await fetch(path, { cache: "no-store" });
        if (!res.ok) return { exists: false };
        const blob = await res.blob();
        const valid = await isValidSwfBlob(blob);
        return { exists: valid, size: blob.size, blob };
      } catch {
        return { exists: false };
      }
    }

    async refreshCatalogStates() {
      let availableCount = 0;
      for (const game of GAMES_CATALOG) {
        const storedSwf = await this.db.getFile(game.swfPath);
        let swfState = { available: false, source: "ausente", size: 0 };

        if (storedSwf && storedSwf.blob) {
          const valid = await isValidSwfBlob(storedSwf.blob);
          if (valid) {
            swfState = { available: true, source: "IndexedDB", size: storedSwf.size };
          } else {
            swfState = { available: false, source: "SWF inválido no IndexedDB", size: storedSwf.size };
          }
        } else {
          const localProbe = await this.probeLocalSwf(game.swfPath);
          if (localProbe.exists) {
            swfState = { available: true, source: "Local (assets/games/)", size: localProbe.size };
          }
        }

        if (swfState.available) availableCount += 1;

        const storedImg = await this.db.getFile(game.imagePath);
        let imageSrc = game.imagePath;
        let imageSource = "Local";
        if (storedImg && storedImg.blob) {
          imageSrc = URL.createObjectURL(storedImg.blob);
          imageSource = "Importada";
        }

        this.gameStates.set(game.id, {
          ...swfState,
          imageSrc,
          imageSource,
        });
      }

      const countBadge = this.dom["badge-games-count"];
      countBadge.textContent = `Jogos: ${availableCount}/6`;
      countBadge.className = `status-pill ${availableCount === 6 ? "status-ok" : "status-info"}`;

      this.renderCatalogCards();
    }

    renderCatalogCards() {
      const grid = this.dom["games-grid"];
      grid.innerHTML = "";

      for (const game of GAMES_CATALOG) {
        const state = this.gameStates.get(game.id) || {
          available: false,
          source: "ausente",
          imageSrc: game.imagePath,
        };

        const card = document.createElement("article");
        card.className = "game-card";
        card.dataset.gameId = game.id;

        const media = document.createElement("div");
        media.className = "card-media";
        media.style.cursor = "pointer";
        media.title = "Toque para jogar em Tela Cheia";
        media.onclick = () => {
          playBtn.click();
        };

        const img = document.createElement("img");
        img.src = state.imageSrc;
        img.alt = `${game.name} — ${game.visualHint}`;
        img.loading = "lazy";
        img.onerror = () => {
          img.remove();
          const ph = document.createElement("div");
          ph.className = "card-placeholder";
          ph.innerHTML = `<strong>${game.name}</strong><span>Placeholder visual: ${game.visualHint}</span>`;
          media.appendChild(ph);
        };
        media.appendChild(img);

        const epTag = document.createElement("span");
        epTag.className = "card-episode-tag";
        epTag.textContent = game.episode;
        media.appendChild(epTag);

        const statusBadge = document.createElement("span");
        statusBadge.className = `card-status-badge ${state.available ? "is-ready" : "is-missing"}`;
        statusBadge.textContent = state.available ? `Pronto (${state.source})` : "SWF ausente";
        media.appendChild(statusBadge);

        const body = document.createElement("div");
        body.className = "card-body";

        const titleRow = document.createElement("div");
        titleRow.className = "card-title-row";
        const h3 = document.createElement("h3");
        h3.textContent = game.name;
        titleRow.appendChild(h3);

        const desc = document.createElement("p");
        desc.className = "card-desc";
        desc.textContent = game.description;

        const meta = document.createElement("div");
        meta.className = "card-file-meta";
        meta.innerHTML = `Arquivo: <code>${game.swfPath}</code>${
          state.available ? ` • ${formatBytes(state.size)}` : ""
        }`;

        const actions = document.createElement("div");
        actions.className = "card-actions";

        const playBtn = document.createElement("button");
        playBtn.type = "button";
        playBtn.className = `btn ${state.available ? "btn-primary" : "btn-secondary"} btn-play`;
        playBtn.textContent = state.available ? "▶ Play" : "Importar SWF para Jogar";
        playBtn.addEventListener("click", () => {
          if (state.available) {
            this.openGamePlayer(game);
          } else {
            this.logger.log("LAUNCHER", "WARN", "Tentativa de Play com SWF ausente", game.id, game.swfPath);
            this.openQuickImportModal(game);
          }
        });

        const imgBtn = document.createElement("button");
        imgBtn.type = "button";
        imgBtn.className = "btn btn-outline btn-compact";
        imgBtn.title = "Substituir imagem deste card";
        imgBtn.textContent = "Capa";
        imgBtn.addEventListener("click", () => {
          this.replaceImageGameId = game.id;
          this.dom["input-replace-card-image"].click();
        });

        actions.append(playBtn, imgBtn);
        body.append(titleRow, desc, meta, actions);
        card.append(media, body);
        grid.appendChild(card);
      }
    }

    /* ----------------------------------------------------------------------
       Player Dedicado
       ---------------------------------------------------------------------- */
    async openGamePlayer(game) {
      this.activeGame = game;
      this.dom["player-game-title"].textContent = game.name;
      const state = this.gameStates.get(game.id);
      this.dom["player-game-source"].textContent = state?.available
        ? `Fonte: ${state.source}`
        : "Arquivo ausente";

      this.switchView("player");
      this.updateOrientationHint();
      this.logger.log("PLAYER", "INFO", "Abertura do jogo solicitada", game.id, game.swfPath);
      
      // Regra: independente do jogo, ao clicar em play ou foto, inicia em Fullscreen
      await this.enterFullscreen();

      await this.loadGameIntoRuffle(game);
    }

    async loadGameIntoRuffle(game) {
      this.teardownPlayerInstance();
      this.hidePlayerError();
      this.showPlayerLoading("Verificando arquivo SWF e motor Ruffle...");

      try {
        // 1) Resolve fonte do SWF (IndexedDB ou local)
        let swfUrl = game.swfPath;
        const storedSwf = await this.db.getFile(game.swfPath);
        if (storedSwf && storedSwf.blob) {
          if (!(await isValidSwfBlob(storedSwf.blob))) {
            throw new Error("O arquivo armazenado não possui assinatura SWF válida (FWS/CWS/ZWS).");
          }
          this.activeSwfObjectUrl = URL.createObjectURL(storedSwf.blob);
          swfUrl = this.activeSwfObjectUrl;
        } else {
          const probe = await this.probeLocalSwf(game.swfPath);
          if (!probe.exists) {
            throw new Error(`O arquivo ${game.swfPath} não foi encontrado ou não é um SWF válido.`);
          }
        }

        // 2) Garante carregamento do Ruffle
        this.showPlayerLoading("Inicializando Ruffle Web...");
        await this.ruffle.ensureLoaded(this.prefs.cdnFallback);

        // 3) Cria instância do player Ruffle
        const ruffleAPI = window.RufflePlayer.newest();
        const player = ruffleAPI.createPlayer();
        this.activeRufflePlayer = player;

        const config = this.ruffle.buildPlayerConfig(this.prefs.aspectRatio);
        try {
          if (typeof player.config === "object") {
            Object.assign(player.config, config);
          }
        } catch (cfgErr) {
          this.logger.log("RUFFLE", "WARN", "Configuração parcial do Ruffle", game.id, cfgErr.message);
        }

        this.dom["ruffle-mount"].innerHTML = "";
        this.dom["ruffle-mount"].appendChild(player);

        this.showPlayerLoading(`Carregando ${game.name}...`);
        await player.load({ url: swfUrl, ...config });

        this.hidePlayerLoading();
        this.logger.log("PLAYER", "INFO", "Jogo carregado no Ruffle com sucesso", game.id, {
          aspectRatio: this.prefs.aspectRatio,
          ruffleMode: this.ruffle.mode,
        });
      } catch (err) {
        this.hidePlayerLoading();
        this.logger.log("PLAYER", "ERROR", "Falha ao carregar jogo no player", game.id, err.message);
        this.showPlayerError(
          "Falha ao iniciar o jogo",
          err.message || "Erro desconhecido durante a inicialização do Ruffle."
        );
      }
    }

    teardownPlayerInstance() {
      if (this.activeRufflePlayer) {
        try {
          if (typeof this.activeRufflePlayer.pause === "function") {
            this.activeRufflePlayer.pause();
          }
          this.activeRufflePlayer.remove();
        } catch {
          // Ignora na remoção
        }
        this.activeRufflePlayer = null;
      }
      if (this.activeSwfObjectUrl) {
        URL.revokeObjectURL(this.activeSwfObjectUrl);
        this.activeSwfObjectUrl = null;
      }
      if (this.dom["ruffle-mount"]) {
        this.dom["ruffle-mount"].innerHTML = "";
      }
    }

    async restartCurrentGame() {
      if (!this.activeGame) return;
      this.logger.log("PLAYER", "INFO", "Reinício do player acionado", this.activeGame.id);
      await this.loadGameIntoRuffle(this.activeGame);
    }

    closePlayer() {
      const closedId = this.activeGame?.id || "-";
      this.exitFullscreen();
      this.teardownPlayerInstance();
      this.activeGame = null;
      this.switchView("catalog");
      this.logger.log("PLAYER", "INFO", "Retornou do player ao catálogo", closedId);
    }

    applyAspectRatioClass(mode) {
      const stage = this.dom["player-stage"];
      stage.classList.remove("ratio-4-3", "ratio-16-9", "ratio-fit", "ratio-stretch");
      if (mode === "4:3") stage.classList.add("ratio-4-3");
      else if (mode === "16:9") stage.classList.add("ratio-16-9");
      else if (mode === "stretch") stage.classList.add("ratio-stretch");
      else stage.classList.add("ratio-fit");

      const hudLabels = { fit: "Ajustar", stretch: "Esticado", "4:3": "4:3", "16:9": "16:9" };
      if (this.dom["btn-hud-cycle-ratio"]) {
        this.dom["btn-hud-cycle-ratio"].textContent = `Proporção: ${hudLabels[mode] || mode}`;
      }
    }

    changeAspectRatio(mode) {
      this.prefs.aspectRatio = mode;
      this.savePrefs();
      this.applyAspectRatioClass(mode);

      if (this.activeRufflePlayer) {
        const config = this.ruffle.buildPlayerConfig(mode);
        try {
          if (typeof this.activeRufflePlayer.config === "object") {
            Object.assign(this.activeRufflePlayer.config, config);
          }
        } catch (err) {
          this.logger.log("RUFFLE", "WARN", "Falha ao atualizar proporção em tempo real", this.activeGame?.id || "-", err.message);
        }
      }

      this.logger.log("PLAYER", "INFO", `Proporção alterada para '${mode}'`, this.activeGame?.id || "-");
    }

    closeFullscreenHudMenu() {
      this.dom["fullscreen-hud-menu"]?.classList.add("hidden");
      this.dom["fullscreen-hud"]?.classList.remove("is-open");
    }

    applyFullscreenUiState(active) {
      this.isFullscreenActive = Boolean(active);
      this.dom["app-shell"]?.classList.toggle("is-fullscreen", this.isFullscreenActive);
      this.dom["fullscreen-hud"]?.classList.toggle("hidden", !this.isFullscreenActive);
      if (!this.isFullscreenActive) {
        this.closeFullscreenHudMenu();
      }
      if (this.dom["btn-player-fullscreen"]) {
        this.dom["btn-player-fullscreen"].textContent = this.isFullscreenActive
          ? "⛶ Sair Tela Cheia"
          : "⛶ Tela Cheia";
      }
    }

    async toggleFullscreen() {
      if (this.isFullscreenActive || document.fullscreenElement) {
        await this.exitFullscreen();
      } else {
        await this.enterFullscreen();
      }
    }

    async enterFullscreen() {
      const target = this.dom["view-player"] || document.documentElement;
      const gameId = this.activeGame?.id || "-";

      // Ativa o palco imersivo sem barras no app mesmo se a Fullscreen API do WebView bloquear
      this.applyFullscreenUiState(true);
      if (window.AndroidBridge && typeof window.AndroidBridge.setFullscreen === "function") {
        window.AndroidBridge.setFullscreen(true);
      }

      const requestFn = target.requestFullscreen || target.webkitRequestFullscreen;
      if (typeof requestFn !== "function") {
        this.logger.log("PLAYER", "INFO", "Tela cheia imersiva do app ativada (Fullscreen API ausente no navegador)", gameId);
        return;
      }

      try {
        const maybePromise = requestFn.call(target);
        if (maybePromise && typeof maybePromise.then === "function") {
          await maybePromise;
        }
        this.logger.log("PLAYER", "INFO", "Tela cheia ativada via Fullscreen API", gameId);
      } catch (err) {
        this.logger.log(
          "PLAYER",
          "WARN",
          "Fullscreen API rejeitada pelo navegador; mantendo modo imersivo sem barras do player",
          gameId,
          err.message
        );
      }
    }

    async exitFullscreen() {
      const gameId = this.activeGame?.id || "-";
      this.applyFullscreenUiState(false);

      if (window.AndroidBridge && typeof window.AndroidBridge.setFullscreen === "function") {
        window.AndroidBridge.setFullscreen(false);
      }

      if (document.fullscreenElement) {
        try {
          await document.exitFullscreen();
          this.logger.log("PLAYER", "INFO", "Saiu da tela cheia", gameId);
        } catch (err) {
          this.logger.log("PLAYER", "WARN", "Falha ao sair da Fullscreen API", gameId, err.message);
        }
      }
    }

    onFullscreenChanged() {
      if (!document.fullscreenElement && this.isFullscreenActive) {
        // Caso o usuário pressione ESC ou saia pelo gesto do navegador
        const inAndroidBridge = Boolean(window.AndroidBridge && typeof window.AndroidBridge.setFullscreen === "function");
        if (!inAndroidBridge) {
          this.applyFullscreenUiState(false);
        }
      } else if (document.fullscreenElement) {
        this.applyFullscreenUiState(true);
      }
    }

    updateOrientationHint() {
      const hint = this.dom["portrait-orientation-hint"];
      if (!hint || this.dom["view-player"].classList.contains("hidden") || this.orientationHintDismissed) {
        hint?.classList.add("hidden");
        return;
      }
      const isPortraitPhone = window.innerHeight > window.innerWidth && window.innerWidth < 768;
      hint.classList.toggle("hidden", !isPortraitPhone);
    }

    showPlayerLoading(text) {
      this.dom["player-loading-text"].textContent = text;
      this.dom["player-loading-overlay"].classList.remove("hidden");
    }

    hidePlayerLoading() {
      this.dom["player-loading-overlay"].classList.add("hidden");
    }

    showPlayerError(title, desc) {
      this.dom["player-error-title"].textContent = title;
      this.dom["player-error-desc"].textContent = desc;
      const actions = this.dom["player-error-actions"];
      actions.innerHTML = "";

      const goFiles = document.createElement("button");
      goFiles.type = "button";
      goFiles.className = "btn btn-primary btn-compact";
      goFiles.textContent = "Importar SWF / Ruffle";
      goFiles.onclick = () => {
        this.teardownPlayerInstance();
        this.switchView("files");
      };

      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "btn btn-secondary btn-compact";
      retryBtn.textContent = "Tentar novamente";
      retryBtn.onclick = () => this.restartCurrentGame();

      const backBtn = document.createElement("button");
      backBtn.type = "button";
      backBtn.className = "btn btn-outline btn-compact";
      backBtn.textContent = "Voltar";
      backBtn.onclick = () => this.closePlayer();

      actions.append(goFiles, retryBtn, backBtn);
      this.dom["player-error-overlay"].classList.remove("hidden");
    }

    hidePlayerError() {
      this.dom["player-error-overlay"].classList.add("hidden");
    }

    /* ----------------------------------------------------------------------
       Importação (ZIP, múltiplos arquivos, pasta e associação manual)
       ---------------------------------------------------------------------- */
    openQuickImportModal(game) {
      this.modalTargetGameId = game.id;
      this.dom["modal-title"].textContent = `${game.name} — SWF ausente`;
      this.dom["modal-desc"].textContent =
        "Este jogo ainda não possui o arquivo SWF salvo localmente. Selecione o arquivo correspondente no seu aparelho.";
      this.dom["modal-expected-path"].textContent = game.swfPath;
      this.dom["quick-import-modal"].classList.remove("hidden");
    }

    closeQuickImportModal() {
      this.modalTargetGameId = null;
      this.dom["quick-import-modal"].classList.add("hidden");
    }

    async importSingleSwfForGame(file, gameId) {
      const game = GAMES_CATALOG.find((g) => g.id === gameId);
      if (!game) return;
      if (getFileExtension(file.name) !== ".swf") {
        this.logger.log("IMPORT", "ERROR", "Arquivo selecionado não é .swf", gameId, file.name);
        this.showToast("Selecione um arquivo com extensão .swf.", true);
        return;
      }
      if (!(await isValidSwfBlob(file))) {
        this.logger.log("IMPORT", "ERROR", "Arquivo SWF inválido (assinatura FWS/CWS/ZWS ausente)", gameId, file.name);
        this.showToast("Arquivo SWF inválido ou corrompido.", true);
        return;
      }
      try {
        await this.db.putFile({
          path: game.swfPath,
          name: file.name,
          category: "swf",
          blob: file,
          gameId: game.id,
          source: "import-direto",
        });
        this.logger.log("IMPORT", "INFO", "SWF importado e associado ao jogo", game.id, `${file.name} (${file.size} B)`);
        this.showToast(`${game.name} pronto para jogar!`);
        await this.refreshAllAssets();
      } catch (err) {
        this.logger.log("IMPORT", "ERROR", "Falha ao salvar SWF", game.id, err.message);
        this.showToast(err.message, true);
      }
    }

    async importSingleImageForGame(file, gameId) {
      const game = GAMES_CATALOG.find((g) => g.id === gameId);
      if (!game) return;
      const ext = getFileExtension(file.name);
      if (![".jpg", ".jpeg", ".png", ".webp"].includes(ext)) {
        this.showToast("Formato de imagem não suportado. Use JPG, PNG ou WEBP.", true);
        return;
      }
      try {
        await this.db.putFile({
          path: game.imagePath,
          name: file.name,
          category: "image",
          blob: file,
          gameId: game.id,
          source: "capa-personalizada",
        });
        this.logger.log("IMPORT", "INFO", "Imagem de card atualizada", game.id, file.name);
        this.showToast(`Capa de ${game.name} atualizada!`);
        await this.refreshCatalogStates();
      } catch (err) {
        this.logger.log("IMPORT", "ERROR", "Erro ao atualizar capa", game.id, err.message);
        this.showToast(err.message, true);
      }
    }

    classifyFileAutomatically(relPath, fileName) {
      const lowerName = fileName.toLowerCase();
      const lowerPath = stripProjectPrefix(relPath).toLowerCase();
      const ext = getFileExtension(lowerName);

      if (!ALLOWED_EXTENSIONS.has(ext)) {
        return { action: "reject", reason: `Extensão não permitida (${ext || "sem extensão"})` };
      }

      // 1. Correspondência exata dos 6 SWFs
      const swfGame = GAMES_CATALOG.find((g) => g.swfFileName === lowerName);
      if (swfGame) {
        return { action: "store", category: "swf", path: swfGame.swfPath, gameId: swfGame.id };
      }

      // 2. Correspondência das 6 imagens de card
      const imgGame = GAMES_CATALOG.find(
        (g) =>
          g.imageFileName === lowerName ||
          g.id === lowerName.replace(/\.(jpg|jpeg|png|webp)$/, "")
      );
      if (imgGame && [".jpg", ".jpeg", ".png", ".webp"].includes(ext)) {
        return { action: "store", category: "image", path: imgGame.imagePath, gameId: imgGame.id };
      }

      // 3. Arquivos do Ruffle
      if (
        lowerPath.startsWith("ruffle/") ||
        lowerName === "ruffle.js" ||
        (ext === ".wasm" && lowerName.includes("ruffle")) ||
        (ext === ".js" && lowerName.includes("ruffle"))
      ) {
        const cleanRufflePath = lowerPath.startsWith("ruffle/") ? lowerPath : `ruffle/${fileName}`;
        return { action: "store", category: "ruffle", path: cleanRufflePath, gameId: null };
      }

      // 4. SWF ou imagem com nome diferente -> associação manual
      if (ext === ".swf" || [".jpg", ".jpeg", ".png", ".webp"].includes(ext)) {
        return { action: "manual", ext };
      }

      return { action: "ignore", reason: "Arquivo auxiliar não necessário no armazenamento" };
    }

    setImportProgress(visible, label = "", percent = 0) {
      const box = this.dom["import-progress-box"];
      box.classList.toggle("hidden", !visible);
      if (visible) {
        this.dom["import-progress-label"].textContent = label;
        this.dom["import-progress-percent"].textContent = `${percent}%`;
        this.dom["import-progress-bar"].style.width = `${percent}%`;
      }
    }

    async handleZipImport(zipFile) {
      this.logger.log("IMPORT", "INFO", "Iniciando importação de pacote ZIP", "-", `${zipFile.name} (${zipFile.size} B)`);
      this.setImportProgress(true, `Lendo ZIP: ${sanitizeDisplayName(zipFile.name)}`, 10);

      try {
        if (zipFile.size > MAX_ZIP_TOTAL_BYTES) {
          throw new Error(`O arquivo ZIP excede o limite de ${formatBytes(MAX_ZIP_TOTAL_BYTES)}.`);
        }
        const buffer = await zipFile.arrayBuffer();
        const { entries, rejected } = await ZipCodec.parseZip(buffer, (pct, currentPath) => {
          this.setImportProgress(true, `Extraindo: ${sanitizeDisplayName(currentPath)}`, Math.max(10, Math.min(80, pct)));
        });

        const fileItems = entries.map((e) => ({
          relPath: e.path,
          name: e.name,
          blob: new Blob([e.data]),
        }));

        await this.processImportedItems(fileItems, rejected, "zip");
      } catch (err) {
        this.setImportProgress(false);
        this.logger.log("IMPORT", "ERROR", "Falha ao processar arquivo ZIP", "-", err.message);
        this.renderImportSummary({ imported: [], duplicates: [], rejected: [{ name: zipFile.name, reason: err.message }], manual: 0 });
        this.showToast(`Erro no ZIP: ${err.message}`, true);
      }
    }

    async pickLegalArchiveFolder() {
      this.logger.log("IMPORT", "INFO", "Seleção de pasta de arquivo legal iniciada", "-");

      // 1. Android APK (Storage Access Framework OpenDocumentTree - zero permissões amplas)
      if (
        window.AndroidBridge &&
        typeof window.AndroidBridge.isNativeFolderPickerSupported === "function" &&
        window.AndroidBridge.isNativeFolderPickerSupported() &&
        typeof window.AndroidBridge.pickLegalArchiveFolder === "function"
      ) {
        this.setImportProgress(true, "Aguardando seleção de pasta no Android...", 15);
        window.AndroidBridge.pickLegalArchiveFolder();
        return;
      }

      // 2. Navegadores modernos com File System Access API
      if (typeof window.showDirectoryPicker === "function") {
        try {
          const dirHandle = await window.showDirectoryPicker({ mode: "read" });
          this.setImportProgress(true, `Lendo pasta: ${sanitizeDisplayName(dirHandle.name)}`, 15);
          const collected = [];
          await this.readDirectoryHandleRecursive(dirHandle, "", collected, 0);
          await this.processImportedItems(collected, [], "pasta-legal");
        } catch (err) {
          this.setImportProgress(false);
          if (err && err.name === "AbortError") {
            this.logger.log("IMPORT", "INFO", "Seleção de pasta cancelada pelo usuário", "-");
          } else {
            this.logger.log("IMPORT", "ERROR", "Erro ao ler pasta selecionada", "-", err.message);
            this.showToast(`Erro ao acessar pasta: ${err.message}`, true);
          }
        }
        return;
      }

      // 3. Fallback via input webkitdirectory
      const folderInput = this.dom["input-import-folder"];
      if (folderInput && !folderInput.disabled && "webkitdirectory" in folderInput) {
        folderInput.click();
        return;
      }

      this.logger.log("IMPORT", "WARN", "Seleção de pastas indisponível neste navegador", "-");
      this.showToast("Seu navegador não suporta seleção direta de pastas. Use Importar ZIP ou Selecionar Arquivos.", true);
    }

    async readDirectoryHandleRecursive(dirHandle, prefix, outItems, depth) {
      if (depth > 6 || outItems.length >= MAX_ZIP_ENTRIES) return;
      for await (const [entryName, handle] of dirHandle.entries()) {
        if (outItems.length >= MAX_ZIP_ENTRIES) break;
        if (handle.kind === "directory") {
          await this.readDirectoryHandleRecursive(handle, `${prefix}${entryName}/`, outItems, depth + 1);
        } else if (handle.kind === "file") {
          const file = await handle.getFile();
          outItems.push({
            relPath: `${prefix}${entryName}`,
            name: entryName,
            blob: file,
          });
        }
      }
    }

    onNativeFolderImportCancelled() {
      this.setImportProgress(false);
      this.logger.log("IMPORT", "INFO", "Seleção de pasta Android cancelada", "-");
    }

    async onNativeFolderImportResult(summary) {
      this.setImportProgress(false);
      const imported = Array.isArray(summary?.imported) ? summary.imported : [];
      const duplicates = Array.isArray(summary?.duplicates) ? summary.duplicates : [];
      const rejected = Array.isArray(summary?.rejected) ? summary.rejected : [];
      const manualItems = Array.isArray(summary?.manualItems) ? summary.manualItems : [];

      for (const m of manualItems) {
        this.pendingManualFiles.push({
          id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          name: m.name,
          ext: m.ext,
          size: m.size || 0,
          pendingName: m.pendingName,
          blob: null,
        });
      }

      this.logger.log("IMPORT", "INFO", "Pasta Android processada via SAF", "-", {
        importados: imported.length,
        substituidos: duplicates.length,
        rejeitados: rejected.length,
        manuais: manualItems.length,
      });

      this.renderImportSummary({
        imported,
        duplicates,
        rejected,
        manual: manualItems.length,
      });
      this.renderManualAssociationList();
      await this.refreshAllAssets();

      if (imported.length > 0) {
        this.showToast(`${imported.length} arquivo(s) importado(s) da pasta selecionada!`);
      } else if (manualItems.length > 0) {
        this.showToast(`${manualItems.length} arquivo(s) aguardando associação manual.`);
      } else {
        this.showToast("Nenhum arquivo compatível encontrado na pasta selecionada.", true);
      }
    }

    async handleMultipleFilesImport(files, sourceKind) {
      this.logger.log("IMPORT", "INFO", `Importando ${files.length} item(ns) via ${sourceKind}`, "-");
      this.setImportProgress(true, "Analisando arquivos selecionados...", 15);
      const items = files.map((f) => ({
        relPath: f.webkitRelativePath || f.name,
        name: f.name,
        blob: f,
      }));
      await this.processImportedItems(items, [], sourceKind);
    }

    async processImportedItems(items, preRejected, sourceKind) {
      const imported = [];
      const duplicates = [];
      const rejected = [...preRejected];
      let manualAdded = 0;

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const pct = Math.round(((i + 1) / Math.max(1, items.length)) * 100);
        this.setImportProgress(true, `Validando: ${sanitizeDisplayName(item.name)}`, pct);

        if (item.blob.size > MAX_ZIP_FILE_BYTES) {
          rejected.push({ name: item.name, reason: `Excede ${formatBytes(MAX_ZIP_FILE_BYTES)}` });
          continue;
        }

        const classification = this.classifyFileAutomatically(item.relPath, item.name);
        if (classification.action === "reject") {
          rejected.push({ name: item.name, reason: classification.reason });
          continue;
        }
        if (classification.action === "ignore") {
          continue;
        }

        if (classification.category === "swf" || classification.ext === ".swf") {
          const validSwf = await isValidSwfBlob(item.blob);
          if (!validSwf) {
            rejected.push({ name: item.name, reason: "Assinatura SWF inválida (esperado FWS, CWS ou ZWS)" });
            continue;
          }
        }

        if (classification.action === "manual") {
          this.pendingManualFiles.push({
            id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            name: item.name,
            ext: classification.ext,
            size: item.blob.size,
            blob: item.blob,
          });
          manualAdded += 1;
          continue;
        }

        const existing = await this.db.getFile(classification.path);
        const isDuplicate = Boolean(existing);

        try {
          await this.db.putFile({
            path: classification.path,
            name: item.name,
            category: classification.category,
            blob: item.blob,
            gameId: classification.gameId,
            source: sourceKind,
          });
          if (isDuplicate) duplicates.push(classification.path);
          imported.push(classification.path);
        } catch (err) {
          rejected.push({ name: item.name, reason: err.message });
        }
      }

      this.setImportProgress(false);
      this.logger.log("IMPORT", "INFO", "Importação concluída", "-", {
        importados: imported.length,
        substituidos: duplicates.length,
        rejeitados: rejected.length,
        manuais: manualAdded,
      });

      this.renderImportSummary({ imported, duplicates, rejected, manual: manualAdded });
      this.renderManualAssociationList();
      await this.refreshAllAssets();

      if (imported.length > 0) {
        this.showToast(`${imported.length} arquivo(s) salvo(s) localmente.`);
      } else if (manualAdded > 0) {
        this.showToast(`${manualAdded} arquivo(s) aguardando associação manual.`);
      } else if (rejected.length > 0) {
        this.showToast("Nenhum arquivo válido importado. Verifique o resumo.", true);
      }
    }

    renderImportSummary({ imported, duplicates, rejected, manual }) {
      const box = this.dom["import-summary-box"];
      box.classList.remove("hidden");
      box.innerHTML = `
        <strong>Resumo da importação:</strong>
        <div>• Salvos no aparelho: <strong>${imported.length}</strong> (substituídos: ${duplicates.length})</div>
        <div>• Aguardando associação manual: <strong>${manual}</strong></div>
        <div>• Rejeitados/incompatíveis: <strong>${rejected.length}</strong></div>
        ${
          rejected.length
            ? `<div style="margin-top:6px;color:#ff8ea2;">${rejected
                .slice(0, 6)
                .map((r) => `• ${sanitizeDisplayName(r.name)}: ${sanitizeDisplayName(r.reason)}`)
                .join("<br>")}</div>`
            : ""
        }
      `;
    }

    renderManualAssociationList() {
      const panel = this.dom["manual-association-panel"];
      const list = this.dom["manual-association-list"];
      list.innerHTML = "";

      if (this.pendingManualFiles.length === 0) {
        panel.classList.add("hidden");
        return;
      }

      panel.classList.remove("hidden");
      for (const item of this.pendingManualFiles) {
        const row = document.createElement("div");
        row.className = "manual-item";

        const info = document.createElement("div");
        info.className = "stored-item-info";
        info.innerHTML = `<strong>${sanitizeDisplayName(item.name)}</strong><small>${item.ext.toUpperCase()} • ${formatBytes(item.size)}</small>`;

        const controls = document.createElement("div");
        controls.className = "manual-item-controls";

        const select = document.createElement("select");
        select.className = "select-control";
        select.setAttribute("aria-label", `Escolher jogo destino para ${item.name}`);

        for (const game of GAMES_CATALOG) {
          const opt = document.createElement("option");
          opt.value = game.id;
          opt.textContent = `${game.name} (${item.ext === ".swf" ? "SWF" : "Capa"})`;
          select.appendChild(opt);
        }

        const applyBtn = document.createElement("button");
        applyBtn.type = "button";
        applyBtn.className = "btn btn-primary btn-compact";
        applyBtn.textContent = "Associar";
        applyBtn.onclick = async () => {
          const targetGame = GAMES_CATALOG.find((g) => g.id === select.value);
          if (!targetGame) return;
          const isSwf = item.ext === ".swf";
          try {
            let blobToStore = item.blob;
            if (!blobToStore && item.pendingName) {
              const res = await fetch(`__pending/${encodeURIComponent(item.pendingName)}`, { cache: "no-store" });
              if (!res.ok) throw new Error("Arquivo temporário pendente não encontrado.");
              blobToStore = await res.blob();
            }
            await this.db.putFile({
              path: isSwf ? targetGame.swfPath : targetGame.imagePath,
              name: item.name,
              category: isSwf ? "swf" : "image",
              blob: blobToStore,
              gameId: targetGame.id,
              source: "associacao-manual",
            });
            if (item.pendingName && window.AndroidBridge && typeof window.AndroidBridge.deletePendingFile === "function") {
              window.AndroidBridge.deletePendingFile(item.pendingName);
            }
            this.pendingManualFiles = this.pendingManualFiles.filter((f) => f.id !== item.id);
            this.logger.log("IMPORT", "INFO", "Associação manual aplicada", targetGame.id, item.name);
            this.showToast(`Associado a ${targetGame.name}!`);
            this.renderManualAssociationList();
            await this.refreshAllAssets();
          } catch (err) {
            this.showToast(err.message, true);
          }
        };

        const discardBtn = document.createElement("button");
        discardBtn.type = "button";
        discardBtn.className = "btn btn-danger btn-compact";
        discardBtn.textContent = "Descartar";
        discardBtn.onclick = () => {
          if (item.pendingName && window.AndroidBridge && typeof window.AndroidBridge.deletePendingFile === "function") {
            window.AndroidBridge.deletePendingFile(item.pendingName);
          }
          this.pendingManualFiles = this.pendingManualFiles.filter((f) => f.id !== item.id);
          this.renderManualAssociationList();
        };

        controls.append(select, applyBtn, discardBtn);
        row.append(info, controls);
        list.appendChild(row);
      }
    }

    async refreshStoredFilesPanel() {
      const idbFiles = await this.db.listFiles();
      const mergedMap = new Map();
      for (const rec of idbFiles) {
        mergedMap.set(rec.path, { ...rec, storageOrigin: "idb" });
      }

      if (window.AndroidBridge && typeof window.AndroidBridge.listOverrideFilesJson === "function") {
        try {
          const nativeList = JSON.parse(window.AndroidBridge.listOverrideFilesJson());
          if (Array.isArray(nativeList)) {
            for (const item of nativeList) {
              if (!mergedMap.has(item.path)) {
                mergedMap.set(item.path, { ...item, storageOrigin: "native" });
              }
            }
          }
        } catch {
          // Ignora falha ao listar overrides nativos
        }
      }

      const files = Array.from(mergedMap.values());
      const est = await this.db.estimateStorage();
      const totalLocalBytes = files.reduce((acc, f) => acc + (f.size || 0), 0);

      this.dom["storage-estimate-box"].textContent = est.supported
        ? `Armazenamento: ${formatBytes(totalLocalBytes)} salvos • Cota estimada: ${formatBytes(est.usage)} / ${formatBytes(est.quota)}`
        : `Arquivos salvos: ${formatBytes(totalLocalBytes)} (estimativa de cota não informada pelo navegador)`;

      const list = this.dom["stored-files-list"];
      list.innerHTML = "";

      if (files.length === 0) {
        list.innerHTML =
          '<p style="margin:0;color:var(--text-muted);font-size:0.86rem;">Nenhum arquivo importado localmente ainda. Use os botões acima para selecionar sua pasta de jogos, ZIP ou arquivos.</p>';
        return;
      }

      files.sort((a, b) => a.path.localeCompare(b.path));
      for (const rec of files) {
        const row = document.createElement("div");
        row.className = "stored-item";

        const info = document.createElement("div");
        info.className = "stored-item-info";
        info.innerHTML = `<strong>${sanitizeDisplayName(rec.path)}</strong><small>Categoria: ${String(rec.category || "FILE").toUpperCase()} • ${formatBytes(rec.size)} • Origem: ${sanitizeDisplayName(rec.source || rec.storageOrigin)}</small>`;

        const actions = document.createElement("div");
        actions.className = "stored-item-actions";

        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "btn btn-danger btn-compact";
        removeBtn.textContent = "Remover";
        removeBtn.onclick = async () => {
          await this.db.deleteFile(rec.path);
          if (window.AndroidBridge && typeof window.AndroidBridge.deleteOverrideFile === "function") {
            window.AndroidBridge.deleteOverrideFile(rec.path);
          }
          this.logger.log("STORAGE", "INFO", "Arquivo removido do armazenamento local", rec.gameId || "-", rec.path);
          this.showToast(`Removido: ${rec.path}`);
          await this.refreshAllAssets();
        };

        actions.appendChild(removeBtn);
        row.append(info, actions);
        list.appendChild(row);
      }
    }

    /* ----------------------------------------------------------------------
       Logs & Download do Projeto ZIP
       ---------------------------------------------------------------------- */
    renderLogs() {
      const viewer = this.dom["logs-viewer"];
      if (!viewer) return;

      const filtered = this.logger.entries.filter((entry) => {
        if (this.logFilter === "ALL") return true;
        return entry.type === this.logFilter;
      });

      this.dom["logs-stats-text"].textContent =
        `${this.logger.entries.length} eventos registrados (${formatBytes(this.logger.totalBytes)} / ${formatBytes(MAX_LOG_BYTES)})`;

      viewer.innerHTML = "";
      if (filtered.length === 0) {
        viewer.innerHTML = '<div style="color:var(--text-muted);">Nenhum log para este filtro.</div>';
        return;
      }

      const recentFirst = [...filtered].reverse().slice(0, 200);
      for (const entry of recentFirst) {
        const line = document.createElement("div");
        line.className = `log-line type-${entry.type}`;
        line.textContent = entry.line;
        viewer.appendChild(line);
      }
    }

    exportLogs() {
      try {
        const availableGames = Array.from(this.gameStates.values()).filter((s) => s.available).length;
        const report = this.logger.buildMeReport({
          ruffleStatus: this.ruffle.mode,
          availableGames,
        });
        const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
        const fileName = `henry-stickmin-logs-${stamp}.me`;

        if (window.AndroidBridge && typeof window.AndroidBridge.saveTextFile === "function") {
          const savedPath = window.AndroidBridge.saveTextFile(fileName, report);
          if (savedPath) {
            this.logger.log("LOGGER", "INFO", "Logs exportados via AndroidBridge", "-", fileName);
            this.showToast(`Log salvo: ${fileName}`);
            return;
          }
        }

        const blob = new Blob([report], { type: "text/plain;charset=utf-8" });
        this.triggerDownload(blob, fileName);
        this.logger.log("LOGGER", "INFO", "Arquivo de logs .me exportado", "-", fileName);
        this.showToast(`Log exportado: ${fileName}`);
      } catch (err) {
        this.logger.log("LOGGER", "ERROR", "Falha ao exportar logs .me", "-", err.message);
        this.showToast("Erro ao gerar o arquivo de logs .me.", true);
      }
    }

    async downloadOrganizedProjectZip() {
      this.logger.log("EXPORT", "INFO", "Iniciando empacotamento ZIP do projeto", "-");
      this.showToast("Gerando HenryStickminLegacyCollection.zip...");

      try {
        const entries = [];
        const textPaths = [
          "index.html",
          "css/style.css",
          "js/app.js",
          "README.md",
          "docs/troubleshooting.md",
          "assets/games/README.txt",
          "ruffle/README.txt",
        ];

        for (const p of textPaths) {
          try {
            const res = await fetch(p, { cache: "no-store" });
            if (res.ok) {
              const buf = new Uint8Array(await res.arrayBuffer());
              entries.push({ path: `HenryStickminLegacyCollection/${p}`, data: buf });
            }
          } catch {
            // Continua se algum arquivo opcional de texto não estiver acessível
          }
        }

        // Imagens dos cards (prioriza IndexedDB ou arquivo local)
        for (const game of GAMES_CATALOG) {
          const storedImg = await this.db.getFile(game.imagePath);
          if (storedImg?.blob) {
            entries.push({
              path: `HenryStickminLegacyCollection/${game.imagePath}`,
              data: new Uint8Array(await storedImg.blob.arrayBuffer()),
            });
          } else {
            try {
              const res = await fetch(game.imagePath, { cache: "no-store" });
              if (res.ok) {
                entries.push({
                  path: `HenryStickminLegacyCollection/${game.imagePath}`,
                  data: new Uint8Array(await res.arrayBuffer()),
                });
              }
            } catch {
              // Ignora se imagem ausente
            }
          }
        }

        // Inclui arquivos importados pelo usuário no IndexedDB (SWFs e Ruffle) se existirem
        const storedAll = await this.db.listFiles();
        for (const rec of storedAll) {
          if (rec.category === "swf" || rec.category === "ruffle") {
            entries.push({
              path: `HenryStickminLegacyCollection/${rec.path}`,
              data: new Uint8Array(await rec.blob.arrayBuffer()),
            });
          }
        }

        const zipBlob = await ZipCodec.buildZip(entries);
        const fileName = "HenryStickminLegacyCollection.zip";

        if (window.AndroidBridge && typeof window.AndroidBridge.saveZipBase64 === "function") {
          const bytes = new Uint8Array(await zipBlob.arrayBuffer());
          let bin = "";
          const chunk = 16384;
          for (let i = 0; i < bytes.length; i += chunk) {
            bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
          }
          const saved = window.AndroidBridge.saveZipBase64(fileName, btoa(bin));
          if (saved) {
            this.logger.log("EXPORT", "INFO", "ZIP do projeto salvo via AndroidBridge", "-", `${entries.length} arquivos`);
            this.showToast(`ZIP salvo (${entries.length} arquivos)!`);
            return;
          }
        }

        this.triggerDownload(zipBlob, fileName);
        this.logger.log("EXPORT", "INFO", "ZIP do projeto baixado com sucesso", "-", `${entries.length} arquivos`);
        this.showToast(`Projeto ZIP baixado (${entries.length} arquivos)!`);
      } catch (err) {
        this.logger.log("EXPORT", "ERROR", "Erro ao gerar ZIP do projeto", "-", err.message);
        this.showToast(`Falha ao gerar ZIP: ${err.message}`, true);
      }
    }

    triggerDownload(blob, fileName) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    }
  }

  // Inicialização segura ao carregar o DOM
  document.addEventListener("DOMContentLoaded", () => {
    const app = new AppController();
    window.__HSLC_APP__ = app;
    app.init();
  });
})();
