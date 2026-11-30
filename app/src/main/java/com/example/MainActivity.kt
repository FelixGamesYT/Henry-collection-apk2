package com.example

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.example.ui.theme.MyApplicationTheme
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.nio.charset.StandardCharsets

private const val APP_HOST = "appassets.androidplatform.net"
private const val START_URL = "https://$APP_HOST/index.html"

class MainActivity : ComponentActivity() {

  private var pendingExportBytes: ByteArray? = null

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
            // Tratado silenciosamente se usuário cancelar ou storage falhar
          }
        }
      }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    enableEdgeToEdge()
    setContent {
      MyApplicationTheme {
        HenryLauncherScreen(
            onToggleFullscreen = { enabled -> setImmersiveFullscreen(enabled) },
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
    onToggleFullscreen: (Boolean) -> Unit,
    onRequestSaveDocument: (String, String, ByteArray) -> Unit,
) {
  val context = LocalContext.current
  var webViewRef by remember { mutableStateOf<WebView?>(null) }
  var isCustomViewFullscreen by remember { mutableStateOf(false) }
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
      onToggleFullscreen(false)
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
                  if (isCustomViewFullscreen) Modifier
                  else Modifier.windowInsetsPadding(WindowInsets.safeDrawing)
              ),
  ) {
    AndroidView(
        modifier = Modifier.fillMaxSize(),
        factory = { ctx ->
          val overridesDir = File(ctx.filesDir, "www_overrides").apply { mkdirs() }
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
                    onFullscreenChanged = { enabled ->
                      isCustomViewFullscreen = enabled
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
    private val onFullscreenChanged: (Boolean) -> Unit,
    private val onSaveDocument: (String, String, ByteArray) -> Unit,
) {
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
