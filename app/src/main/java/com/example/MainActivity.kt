package com.example

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.DocumentsContract
import android.util.Base64
import android.view.View
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.example.ui.theme.MyApplicationTheme
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets
import java.util.ArrayDeque
import java.util.concurrent.Executors
import org.json.JSONArray
import org.json.JSONObject

private const val APP_HOST = "appassets.androidplatform.net"
private const val START_URL = "https://$APP_HOST/index.html"
private const val MAX_FOLDER_FILE_BYTES = 100L * 1024L * 1024L
private const val MAX_FOLDER_ENTRIES = 500
private const val MAX_FOLDER_DEPTH = 6

class MainActivity : ComponentActivity() {

  private var pendingExportBytes: ByteArray? = null
  private var activeWebView: WebView? = null
  private val ioExecutor = Executors.newSingleThreadExecutor()

  private val createDocumentLauncher =
      registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val uri = result.data?.data
        val bytes = pendingExportBytes
        pendingExportBytes = null
        if (result.resultCode == Activity.RESULT_OK && uri != null && bytes != null) {
          try {
            contentResolver.openOutputStream(uri)?.use { out ->
              out.write(bytes)
              out.flush()
            }
          } catch (_: Exception) {
            // Tratado caso usuário cancele ou storage falhe
          }
        }
      }

  private val openFolderTreeLauncher =
      registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { treeUri ->
        if (treeUri == null) {
          dispatchJsCallback(
              "window.__HSLC_APP__ && window.__HSLC_APP__.onNativeFolderImportCancelled()"
          )
          return@registerForActivityResult
        }
        val overridesDir = File(filesDir, "www_overrides").apply { mkdirs() }
        val pendingDir = File(filesDir, "www_pending").apply { mkdirs() }
        ioExecutor.execute {
          val summary = importLegalArchiveTree(this, treeUri, overridesDir, pendingDir)
          val jsonLiteral = JSONObject.quote(summary.toString())
          dispatchJsCallback(
              "window.__HSLC_APP__ && window.__HSLC_APP__.onNativeFolderImportResult(JSON.parse($jsonLiteral))"
          )
        }
      }

  private fun dispatchJsCallback(js: String) {
    runOnUiThread {
      activeWebView?.evaluateJavascript(js, null)
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    enableEdgeToEdge()
    setContent {
      MyApplicationTheme {
        HenryLauncherScreen(
            onWebViewReady = { webView -> activeWebView = webView },
            onToggleFullscreen = { enabled -> setImmersiveFullscreen(enabled) },
            onRequestPickFolder = { openFolderTreeLauncher.launch(null) },
            onRequestSaveDocument = { fileName, mimeType, bytes ->
              pendingExportBytes = bytes
              val intent =
                  Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = mimeType
                    putExtra(Intent.EXTRA_TITLE, fileName)
                  }
              createDocumentLauncher.launch(intent)
            },
        )
      }
    }
  }

  override fun onDestroy() {
    ioExecutor.shutdownNow()
    super.onDestroy()
  }

  private fun setImmersiveFullscreen(enabled: Boolean) {
    runOnUiThread {
      val controller = WindowCompat.getInsetsController(window, window.decorView)
      if (enabled) {
        controller.systemBarsBehavior =
            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.hide(WindowInsetsCompat.Type.systemBars())
      } else {
        controller.show(WindowInsetsCompat.Type.systemBars())
      }
    }
  }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun HenryLauncherScreen(
    onWebViewReady: (WebView) -> Unit,
    onToggleFullscreen: (Boolean) -> Unit,
    onRequestPickFolder: () -> Unit,
    onRequestSaveDocument: (String, String, ByteArray) -> Unit,
) {
  var webViewRef by remember { mutableStateOf<WebView?>(null) }
  var isCustomViewFullscreen by remember { mutableStateOf(false) }
  var isAppFullscreen by remember { mutableStateOf(false) }
  var customView by remember { mutableStateOf<View?>(null) }
  var customViewCallback by remember { mutableStateOf<WebChromeClient.CustomViewCallback?>(null) }
  var pendingFileCallback by remember { mutableStateOf<ValueCallback<Array<Uri>>?>(null) }

  val fileChooserLauncher =
      rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val callback = pendingFileCallback
        pendingFileCallback = null
        if (callback == null) return@rememberLauncherForActivityResult

        val uris = mutableListOf<Uri>()
        if (result.resultCode == Activity.RESULT_OK) {
          val data = result.data
          val clip = data?.clipData
          if (clip != null) {
            for (i in 0 until clip.itemCount) {
              clip.getItemAt(i).uri?.let { uris.add(it) }
            }
          } else {
            data?.data?.let { uris.add(it) }
          }
        }
        callback.onReceiveValue(uris.toTypedArray())
      }

  BackHandler {
    val wv = webViewRef
    if (isCustomViewFullscreen) {
      customViewCallback?.onCustomViewHidden()
      customView = null
      customViewCallback = null
      isCustomViewFullscreen = false
      isAppFullscreen = false
      onToggleFullscreen(false)
    } else if (isAppFullscreen) {
      isAppFullscreen = false
      onToggleFullscreen(false)
      wv?.evaluateJavascript(
          "if (window.__HSLC_APP__) { window.__HSLC_APP__.exitFullscreen(); }",
          null,
      )
    } else if (wv != null && wv.canGoBack()) {
      wv.goBack()
    } else {
      wv?.evaluateJavascript(
          "if (window.__HSLC_APP__ && window.__HSLC_APP__.activeGame) { window.__HSLC_APP__.closePlayer(); }",
          null,
      )
    }
  }

  Box(
      modifier =
          Modifier.fillMaxSize()
              .background(Color(0xFF0B0F19))
              .then(
                  if (isCustomViewFullscreen || isAppFullscreen) Modifier
                  else Modifier.windowInsetsPadding(WindowInsets.safeDrawing)
              ),
  ) {
    AndroidView(
        modifier = Modifier.fillMaxSize(),
        factory = { ctx ->
          val overridesDir = File(ctx.filesDir, "www_overrides").apply { mkdirs() }
          val pendingDir = File(ctx.filesDir, "www_pending").apply { mkdirs() }
          WebView(ctx).apply {
            layoutParams =
                ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT,
                )
            setBackgroundColor(android.graphics.Color.parseColor("#0B0F19"))

            settings.apply {
              javaScriptEnabled = true
              domStorageEnabled = true
              databaseEnabled = true
              allowFileAccess = false
              allowContentAccess = true
              mediaPlaybackRequiresUserGesture = false
              mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
              useWideViewPort = true
              loadWithOverviewMode = true
              setSupportZoom(false)
              builtInZoomControls = false
              displayZoomControls = false
            }

            addJavascriptInterface(
                HenryAndroidBridge(
                    overridesDir = overridesDir,
                    pendingDir = pendingDir,
                    onPickFolder = onRequestPickFolder,
                    onFullscreenChanged = { enabled ->
                      post {
                        isAppFullscreen = enabled
                        if (!enabled) isCustomViewFullscreen = false
                      }
                      onToggleFullscreen(enabled)
                    },
                    onSaveDocument = onRequestSaveDocument,
                ),
                "AndroidBridge",
            )

            webViewClient =
                object : WebViewClient() {
                  override fun shouldInterceptRequest(
                      view: WebView?,
                      request: WebResourceRequest?,
                  ): WebResourceResponse? {
                    val uri = request?.url ?: return null
                    if (uri.host != APP_HOST) return null
                    val rawPath = (uri.path ?: "/").removePrefix("/").ifEmpty { "index.html" }
                    val cleanPath = sanitizeRelativePath(rawPath) ?: return null

                    // 0. Arquivos pendentes de associação manual vindos de pasta SAF
                    if (cleanPath.startsWith("__pending/")) {
                      val pendingRel = cleanPath.removePrefix("__pending/")
                      val pendingFile = resolveSafeChild(pendingDir, pendingRel)
                      if (pendingFile != null && pendingFile.isFile) {
                        return WebResourceResponse(
                            guessMimeType(pendingRel),
                            "UTF-8",
                            FileInputStream(pendingFile),
                        )
                      }
                    }

                    // 1. Verifica arquivos importados pelo usuário em filesDir/www_overrides
                    val overrideFile = resolveSafeChild(overridesDir, cleanPath)
                    if (overrideFile != null && overrideFile.isFile) {
                      return WebResourceResponse(
                          guessMimeType(cleanPath),
                          "UTF-8",
                          FileInputStream(overrideFile),
                      )
                    }

                    // 2. Carrega assets empacotados no APK (assets/www/)
                    return try {
                      val assetStream = ctx.assets.open("www/$cleanPath")
                      WebResourceResponse(guessMimeType(cleanPath), "UTF-8", assetStream)
                    } catch (_: Exception) {
                      if (cleanPath == "ruffle/ruffle.js") {
                        WebResourceResponse(
                            "text/plain",
                            "UTF-8",
                            404,
                            "Not Found",
                            emptyMap(),
                            ByteArrayInputStream(ByteArray(0)),
                        )
                      } else {
                        null
                      }
                    }
                  }
                }

            webChromeClient =
                object : WebChromeClient() {
                  override fun onShowFileChooser(
                      webView: WebView?,
                      filePathCallback: ValueCallback<Array<Uri>>?,
                      fileChooserParams: FileChooserParams?,
                  ): Boolean {
                    pendingFileCallback?.onReceiveValue(emptyArray())
                    pendingFileCallback = filePathCallback

                    val allowMultiple =
                        fileChooserParams?.mode == FileChooserParams.MODE_OPEN_MULTIPLE
                    val intent =
                        Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                          addCategory(Intent.CATEGORY_OPENABLE)
                          type = "*/*"
                          putExtra(Intent.EXTRA_ALLOW_MULTIPLE, allowMultiple)
                        }
                    return try {
                      fileChooserLauncher.launch(intent)
                      true
                    } catch (_: Exception) {
                      pendingFileCallback?.onReceiveValue(emptyArray())
                      pendingFileCallback = null
                      false
                    }
                  }

                  override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                    if (view == null) {
                      callback?.onCustomViewHidden()
                      return
                    }
                    customView = view
                    customViewCallback = callback
                    isCustomViewFullscreen = true
                    onToggleFullscreen(true)
                  }

                  override fun onHideCustomView() {
                    customView = null
                    customViewCallback = null
                    isCustomViewFullscreen = false
                    onToggleFullscreen(false)
                  }
                }

            loadUrl(START_URL)
            webViewRef = this
            onWebViewReady(this)
          }
        },
    )

    if (customView != null) {
      AndroidView(
          modifier = Modifier.fillMaxSize(),
          factory = { ctx ->
            FrameLayout(ctx).apply {
              setBackgroundColor(android.graphics.Color.BLACK)
              val viewToAttach = customView
              if (viewToAttach != null) {
                (viewToAttach.parent as? ViewGroup)?.removeView(viewToAttach)
                addView(
                    viewToAttach,
                    FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT,
                    ),
                )
              }
            }
          },
      )
    }
  }
}

private class HenryAndroidBridge(
    private val overridesDir: File,
    private val pendingDir: File,
    private val onPickFolder: () -> Unit,
    private val onFullscreenChanged: (Boolean) -> Unit,
    private val onSaveDocument: (String, String, ByteArray) -> Unit,
) {
  @JavascriptInterface
  fun isNativeFolderPickerSupported(): Boolean = true

  @JavascriptInterface
  fun pickLegalArchiveFolder() {
    onPickFolder()
  }

  @JavascriptInterface
  fun listOverrideFilesJson(): String {
    val array = JSONArray()
    if (!overridesDir.exists()) return array.toString()
    val rootPath = overridesDir.canonicalFile.path
    overridesDir
        .walkTopDown()
        .filter { it.isFile }
        .forEach { file ->
          val canonical = file.canonicalFile.path
          if (canonical.startsWith(rootPath + File.separator)) {
            val rel = canonical.removePrefix(rootPath + File.separator).replace('\\', '/')
            val category =
                when {
                  rel.startsWith("assets/games/") -> "swf"
                  rel.startsWith("assets/images/") -> "image"
                  rel.startsWith("ruffle/") -> "ruffle"
                  else -> "other"
                }
            array.put(
                JSONObject().apply {
                  put("path", rel)
                  put("name", file.name)
                  put("category", category)
                  put("size", file.length())
                  put("source", "pasta-android")
                }
            )
          }
        }
    return array.toString()
  }

  @JavascriptInterface
  fun deletePendingFile(safeName: String): Boolean {
    val clean = sanitizeRelativePath(safeName) ?: return false
    val target = resolveSafeChild(pendingDir, clean) ?: return false
    return if (target.exists()) target.delete() else false
  }

  @JavascriptInterface
  fun saveOverrideBase64(relPath: String, base64Data: String): Boolean {
    val safeRel = sanitizeRelativePath(relPath) ?: return false
    val target = resolveSafeChild(overridesDir, safeRel) ?: return false
    return try {
      val bytes = Base64.decode(base64Data, Base64.DEFAULT)
      target.parentFile?.mkdirs()
      target.writeBytes(bytes)
      true
    } catch (_: Exception) {
      false
    }
  }

  @JavascriptInterface
  fun deleteOverrideFile(relPath: String): Boolean {
    val safeRel = sanitizeRelativePath(relPath) ?: return false
    val target = resolveSafeChild(overridesDir, safeRel) ?: return false
    return if (target.exists()) target.delete() else false
  }

  @JavascriptInterface
  fun clearAllOverrides(): Boolean {
    return try {
      overridesDir.deleteRecursively()
      overridesDir.mkdirs()
      pendingDir.deleteRecursively()
      pendingDir.mkdirs()
      true
    } catch (_: Exception) {
      false
    }
  }

  @JavascriptInterface
  fun saveTextFile(fileName: String, content: String): Boolean {
    val cleanName = fileName.replace(Regex("[^a-zA-Z0-9._-]"), "_")
    onSaveDocument(cleanName, "text/plain", content.toByteArray(StandardCharsets.UTF_8))
    return true
  }

  @JavascriptInterface
  fun saveZipBase64(fileName: String, base64Data: String): Boolean {
    val cleanName = fileName.replace(Regex("[^a-zA-Z0-9._-]"), "_")
    return try {
      val bytes = Base64.decode(base64Data, Base64.DEFAULT)
      onSaveDocument(cleanName, "application/zip", bytes)
      true
    } catch (_: Exception) {
      false
    }
  }

  @JavascriptInterface
  fun setFullscreen(enabled: Boolean) {
    onFullscreenChanged(enabled)
  }
}

private data class FolderNode(val docId: String, val relPrefix: String, val depth: Int)

private data class CanonicalTarget(val path: String, val category: String, val gameId: String?)

private val CANONICAL_SWF_MAP =
    mapOf(
        "flash_crossingthepit.swf" to
            CanonicalTarget("assets/games/flash_crossingthepit.swf", "swf", "crossing-the-pit"),
        "breakingthebank.swf" to
            CanonicalTarget("assets/games/breakingthebank.swf", "swf", "breaking-the-bank"),
        "escapingtheprisongame.swf" to
            CanonicalTarget("assets/games/escapingtheprisongame.swf", "swf", "escaping-the-prison"),
        "stealingthediamondgame.swf" to
            CanonicalTarget(
                "assets/games/stealingthediamondgame.swf",
                "swf",
                "stealing-the-diamond",
            ),
        "infiltratingtheairshipgame.swf" to
            CanonicalTarget(
                "assets/games/infiltratingtheairshipgame.swf",
                "swf",
                "infiltrating-the-airship",
            ),
        "fleeing_the_complex.swf" to
            CanonicalTarget("assets/games/fleeing_the_complex.swf", "swf", "fleeing-the-complex"),
    )

private val CANONICAL_IMAGE_MAP =
    mapOf(
        "crossing-the-pit" to "assets/images/crossing-the-pit.jpg",
        "breaking-the-bank" to "assets/images/breaking-the-bank.jpg",
        "escaping-the-prison" to "assets/images/escaping-the-prison.jpg",
        "stealing-the-diamond" to "assets/images/stealing-the-diamond.jpg",
        "infiltrating-the-airship" to "assets/images/infiltrating-the-airship.jpg",
        "fleeing-the-complex" to "assets/images/fleeing-the-complex.jpg",
    )

private fun importLegalArchiveTree(
    context: Context,
    treeUri: Uri,
    overridesDir: File,
    pendingDir: File,
): JSONObject {
  val importedArr = JSONArray()
  val duplicatesArr = JSONArray()
  val rejectedArr = JSONArray()
  val manualArr = JSONArray()

  val resolver = context.contentResolver
  val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
  val queue = ArrayDeque<FolderNode>()
  queue.add(FolderNode(rootDocId, "", 0))

  var visitedEntries = 0
  val projection =
      arrayOf(
          DocumentsContract.Document.COLUMN_DOCUMENT_ID,
          DocumentsContract.Document.COLUMN_DISPLAY_NAME,
          DocumentsContract.Document.COLUMN_MIME_TYPE,
          DocumentsContract.Document.COLUMN_SIZE,
      )

  while (queue.isNotEmpty() && visitedEntries < MAX_FOLDER_ENTRIES) {
    val node = queue.removeFirst()
    val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, node.docId)
    try {
      resolver.query(childrenUri, projection, null, null, null)?.use { cursor ->
        val idIdx = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
        val nameIdx = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
        val mimeIdx = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_MIME_TYPE)
        val sizeIdx = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_SIZE)

        while (cursor.moveToNext() && visitedEntries < MAX_FOLDER_ENTRIES) {
          visitedEntries += 1
          val childId = cursor.getString(idIdx) ?: continue
          val rawName = cursor.getString(nameIdx) ?: continue
          val mimeType = cursor.getString(mimeIdx) ?: ""
          val reportedSize = if (!cursor.isNull(sizeIdx)) cursor.getLong(sizeIdx) else -1L

          if (rawName.contains("..") || rawName.contains('/') || rawName.contains('\\')) {
            rejectedArr.put(
                JSONObject().apply {
                  put("name", rawName)
                  put("reason", "Nome de arquivo inválido bloqueado por segurança")
                }
            )
            continue
          }

          if (mimeType == DocumentsContract.Document.MIME_TYPE_DIR) {
            if (node.depth < MAX_FOLDER_DEPTH) {
              queue.add(FolderNode(childId, "${node.relPrefix}$rawName/", node.depth + 1))
            }
            continue
          }

          val lowerName = rawName.lowercase()
          val dotIdx = lowerName.lastIndexOf('.')
          val ext = if (dotIdx >= 0) lowerName.substring(dotIdx) else ""
          if (ext !in setOf(".swf", ".js", ".wasm", ".jpg", ".jpeg", ".png", ".webp")) {
            continue
          }

          if (reportedSize > MAX_FOLDER_FILE_BYTES) {
            rejectedArr.put(
                JSONObject().apply {
                  put("name", rawName)
                  put("reason", "Arquivo excede o limite de 100 MB")
                }
            )
            continue
          }

          val relPath = "${node.relPrefix}$rawName"
          val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, childId)

          // Determina destino automático ou associação manual
          val swfTarget = CANONICAL_SWF_MAP[lowerName]
          val baseName = if (dotIdx >= 0) lowerName.substring(0, dotIdx) else lowerName
          val imgTargetPath =
              if (ext in setOf(".jpg", ".jpeg", ".png", ".webp")) CANONICAL_IMAGE_MAP[baseName]
              else null
          val isRuffleFile =
              relPath.lowercase().startsWith("ruffle/") ||
                  lowerName == "ruffle.js" ||
                  ((ext == ".wasm" || ext == ".js") && lowerName.contains("ruffle"))

          val targetPath =
              when {
                swfTarget != null -> swfTarget.path
                imgTargetPath != null -> imgTargetPath
                isRuffleFile -> {
                  val lowerRel = relPath.lowercase()
                  if (lowerRel.startsWith("ruffle/")) relPath else "ruffle/$rawName"
                }
                else -> null
              }

          if (targetPath != null) {
            val safeTarget = sanitizeRelativePath(targetPath)
            val destFile = safeTarget?.let { resolveSafeChild(overridesDir, it) }
            if (destFile == null) {
              rejectedArr.put(
                  JSONObject().apply {
                    put("name", rawName)
                    put("reason", "Caminho de destino bloqueado")
                  }
              )
              continue
            }

            val existed = destFile.exists()
            val copyResult = copyDocumentWithValidation(resolver, docUri, destFile, ext == ".swf")
            if (!copyResult.ok) {
              rejectedArr.put(
                  JSONObject().apply {
                    put("name", rawName)
                    put("reason", copyResult.reason)
                  }
              )
              continue
            }
            if (existed) duplicatesArr.put(safeTarget)
            importedArr.put(safeTarget)
          } else if (ext == ".swf" || ext in setOf(".jpg", ".jpeg", ".png", ".webp")) {
            val safePendingName =
                "${System.currentTimeMillis()}_${visitedEntries}_${rawName.replace(Regex("[^a-zA-Z0-9._-]"), "_")}"
            val pendingFile = resolveSafeChild(pendingDir, safePendingName)
            if (pendingFile != null) {
              val copyResult =
                  copyDocumentWithValidation(resolver, docUri, pendingFile, ext == ".swf")
              if (!copyResult.ok) {
                rejectedArr.put(
                    JSONObject().apply {
                      put("name", rawName)
                      put("reason", copyResult.reason)
                    }
                )
              } else {
                manualArr.put(
                    JSONObject().apply {
                      put("pendingName", safePendingName)
                      put("name", rawName)
                      put("ext", ext)
                      put("size", pendingFile.length())
                    }
                )
              }
            }
          }
        }
      }
    } catch (e: Exception) {
      rejectedArr.put(
          JSONObject().apply {
            put("name", node.relPrefix.ifEmpty { "pasta" })
            put("reason", e.message ?: "Erro ao ler diretório selecionado")
          }
      )
    }
  }

  return JSONObject().apply {
    put("imported", importedArr)
    put("duplicates", duplicatesArr)
    put("rejected", rejectedArr)
    put("manualItems", manualArr)
  }
}

private data class CopyValidationResult(val ok: Boolean, val reason: String = "")

private fun copyDocumentWithValidation(
    resolver: android.content.ContentResolver,
    sourceUri: Uri,
    destFile: File,
    validateSwfHeader: Boolean,
): CopyValidationResult {
  destFile.parentFile?.mkdirs()
  val tempFile = File(destFile.parentFile, "${destFile.name}.tmp")
  try {
    var totalRead = 0L
    val header = ByteArray(4)
    var headerRead = 0
    val buffer = ByteArray(16384)

    resolver.openInputStream(sourceUri)?.use { input ->
      FileOutputStream(tempFile).use { output ->
        while (true) {
          val n = input.read(buffer)
          if (n <= 0) break
          if (headerRead < 4) {
            val take = minOf(4 - headerRead, n)
            System.arraycopy(buffer, 0, header, headerRead, take)
            headerRead += take
          }
          totalRead += n
          if (totalRead > MAX_FOLDER_FILE_BYTES) {
            tempFile.delete()
            return CopyValidationResult(false, "Arquivo excede o limite de 100 MB")
          }
          output.write(buffer, 0, n)
        }
        output.flush()
      }
    } ?: return CopyValidationResult(false, "Não foi possível abrir o arquivo selecionado")

    if (validateSwfHeader) {
      if (headerRead < 3) {
        tempFile.delete()
        return CopyValidationResult(false, "Arquivo SWF vazio ou truncado")
      }
      val sig = String(header, 0, 3, StandardCharsets.US_ASCII)
      if (sig != "FWS" && sig != "CWS" && sig != "ZWS") {
        tempFile.delete()
        return CopyValidationResult(false, "Assinatura SWF inválida (esperado FWS, CWS ou ZWS)")
      }
    }

    if (destFile.exists()) destFile.delete()
    if (!tempFile.renameTo(destFile)) {
      tempFile.copyTo(destFile, overwrite = true)
      tempFile.delete()
    }
    return CopyValidationResult(true)
  } catch (e: Exception) {
    tempFile.delete()
    return CopyValidationResult(false, e.message ?: "Erro ao copiar arquivo")
  }
}

private fun sanitizeRelativePath(rawPath: String): String? {
  val normalized = rawPath.replace('\\', '/').trimStart('/')
  if (normalized.isEmpty() || normalized.contains('\u0000')) return null
  val parts = normalized.split('/').filter { it.isNotEmpty() && it != "." }
  if (parts.isEmpty() || parts.any { it == ".." || it.contains("..") }) return null
  return parts.joinToString("/")
}

private fun resolveSafeChild(root: File, relPath: String): File? {
  return try {
    val rootCanonical = root.canonicalFile
    val candidate = File(rootCanonical, relPath).canonicalFile
    if (candidate.path.startsWith(rootCanonical.path + File.separator)) candidate else null
  } catch (_: Exception) {
    null
  }
}

private fun guessMimeType(path: String): String {
  val lower = path.lowercase()
  return when {
    lower.endsWith(".html") -> "text/html"
    lower.endsWith(".css") -> "text/css"
    lower.endsWith(".js") || lower.endsWith(".mjs") -> "application/javascript"
    lower.endsWith(".wasm") -> "application/wasm"
    lower.endsWith(".swf") -> "application/x-shockwave-flash"
    lower.endsWith(".jpg") || lower.endsWith(".jpeg") -> "image/jpeg"
    lower.endsWith(".png") -> "image/png"
    lower.endsWith(".webp") -> "image/webp"
    lower.endsWith(".json") -> "application/json"
    lower.endsWith(".txt") || lower.endsWith(".md") -> "text/plain"
    else -> "application/octet-stream"
  }
}
