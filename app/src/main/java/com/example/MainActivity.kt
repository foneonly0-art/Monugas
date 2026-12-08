package com.example

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.print.PrintAttributes
import android.print.PrintManager
import android.util.Base64
import android.view.ViewGroup
import android.webkit.GeolocationPermissions
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.example.ui.theme.MyApplicationTheme
import java.io.ByteArrayInputStream
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors
import org.json.JSONArray
import org.json.JSONObject

/**
 * BQQU SMART — Fully Offline, Single-Device Native Android Host Activity.
 *
 * Hosts the upgraded React/TypeScript/Vite SPA strictly from local APK assets over the
 * trusted virtual origin `https://bqqu.local/` with ZERO `INTERNET` permission.
 * Connects to [BqquDatabaseManager] (canonical SQLite data authority),
 * [BqquKeystoreManager] (Android Keystore AES-GCM master key wrapper), and
 * [BqquBackupManager] (atomic SHA-256 verified ZIP backup/restore with rollback).
 */
class MainActivity : ComponentActivity() {

  private lateinit var dbManager: BqquDatabaseManager
  private lateinit var keystoreManager: BqquKeystoreManager
  private lateinit var backupManager: BqquBackupManager

  private val ioExecutor = Executors.newSingleThreadExecutor()
  private val mainHandler = Handler(Looper.getMainLooper())

  private var webView: WebView? = null
  private var printWebView: WebView? = null
  private var webCanGoBack: Boolean = false
  private var isReady by mutableStateOf(false)
  private var loadError by mutableStateOf<String?>(null)

  // Pending Activity Result callbacks
  private var pendingFileChooserCallback: ValueCallback<Array<Uri>>? = null
  private var pendingPickJsonRequestId: String? = null
  private var pendingExportZipRequestId: String? = null
  private var pendingExportZipFileName: String = "bqqu_smart_backup.zip"
  private var pendingExportZipPassphrase: String? = null
  private var pendingImportZipRequestId: String? = null
  private var pendingImportZipPassphrase: String? = null
  private var pendingGpsRequestId: String? = null
  private var pendingCameraPermissionRequest: PermissionRequest? = null
  private var pendingGeoOrigin: String? = null
  private var pendingGeoCallback: GeolocationPermissions.Callback? = null

  private val fileChooserLauncher =
    registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
      val cb = pendingFileChooserCallback
      pendingFileChooserCallback = null
      cb?.onReceiveValue(if (uris.isNullOrEmpty()) null else uris.toTypedArray())
    }

  private val pickBackupJsonLauncher =
    registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
      val reqId = pendingPickJsonRequestId
      pendingPickJsonRequestId = null
      if (reqId == null) return@registerForActivityResult
      if (uri == null) {
        sendRpcError(reqId, "Backup selection cancelled.")
        return@registerForActivityResult
      }
      ioExecutor.execute {
        try {
          val text = contentResolver.openInputStream(uri)?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }
            ?: throw IllegalStateException("Unable to read selected backup file.")
          sendRpcSuccess(reqId, JSONObject().put("content", text).put("fileName", uri.lastPathSegment ?: "backup.json"))
        } catch (e: Exception) {
          sendRpcError(reqId, e.message ?: "Failed to read backup JSON.")
        }
      }
    }

  private val exportBackupZipLauncher =
    registerForActivityResult(ActivityResultContracts.CreateDocument("application/octet-stream")) { uri ->
      val reqId = pendingExportZipRequestId
      val fName = pendingExportZipFileName
      val passphrase = pendingExportZipPassphrase
      pendingExportZipRequestId = null
      pendingExportZipPassphrase = null
      if (reqId == null) return@registerForActivityResult
      if (uri == null) {
        sendRpcError(reqId, "Backup export cancelled.")
        return@registerForActivityResult
      }
      ioExecutor.execute {
        try {
          val out = contentResolver.openOutputStream(uri)
            ?: throw IllegalStateException("Unable to open destination file for backup.")
          val result = out.use { backupManager.exportBackupZip(it, fName, passphrase) }
          sendRpcSuccess(
            reqId,
            JSONObject()
              .put("fileName", result.fileName)
              .put("sizeBytes", result.sizeBytes)
              .put("sha256", result.sha256)
              .put("attachmentCount", result.attachmentCount)
              .put("schemaVersion", result.schemaVersion)
              .put("encrypted", result.encrypted)
              .put("format", result.format)
          )
        } catch (e: Exception) {
          sendRpcError(reqId, e.message ?: "Failed to create verified backup archive.")
        }
      }
    }

  private val importBackupZipLauncher =
    registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
      val reqId = pendingImportZipRequestId
      val passphrase = pendingImportZipPassphrase
      pendingImportZipRequestId = null
      pendingImportZipPassphrase = null
      if (reqId == null) return@registerForActivityResult
      if (uri == null) {
        sendRpcError(reqId, "Backup restore cancelled.")
        return@registerForActivityResult
      }
      ioExecutor.execute {
        try {
          val input = contentResolver.openInputStream(uri)
            ?: throw IllegalStateException("Unable to open selected backup archive.")
          val res = input.use { backupManager.verifyAndRestoreBackupZip(it, passphrase) }
          sendRpcSuccess(
            reqId,
            JSONObject()
              .put("restoredRevision", res.restoredRevision)
              .put("attachmentCount", res.attachmentCount)
              .put("schemaVersion", res.schemaVersion)
              .put("encrypted", res.encrypted)
              .put("message", res.message)
          )
          // Push restored canonical SQLite state into WebView cleanly
          pushNativeInitPayload()
        } catch (e: Exception) {
          sendRpcError(reqId, e.message ?: "Restore failed; previous data preserved via automatic rollback.")
        }
      }
    }

  private val cameraPermissionLauncher =
    registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
      val permReq = pendingCameraPermissionRequest
      pendingCameraPermissionRequest = null
      if (permReq != null) {
        if (granted) {
          permReq.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
        } else {
          permReq.deny()
        }
      }
    }

  private val locationPermissionLauncher =
    registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { results ->
      val granted = results[Manifest.permission.ACCESS_FINE_LOCATION] == true ||
        results[Manifest.permission.ACCESS_COARSE_LOCATION] == true

      val geoCb = pendingGeoCallback
      val geoOrigin = pendingGeoOrigin
      pendingGeoCallback = null
      pendingGeoOrigin = null
      if (geoCb != null && geoOrigin != null) {
        geoCb.invoke(geoOrigin, granted, false)
      }

      val reqId = pendingGpsRequestId
      pendingGpsRequestId = null
      if (reqId != null) {
        if (granted) {
          captureOfflineGpsFix(reqId)
        } else {
          sendRpcError(reqId, "Location permission denied. Grant GPS access or enter coordinates manually.")
        }
      }
    }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    enableEdgeToEdge()

    dbManager = BqquDatabaseManager(this)
    keystoreManager = BqquKeystoreManager(this)
    backupManager = BqquBackupManager(this, dbManager)

    // Pre-initialize canonical SQLite DB off the main thread so first handshake is instant
    ioExecutor.execute {
      try {
        dbManager.ensureOpen()
      } catch (e: Exception) {
        mainHandler.post { loadError = "Database startup error: ${e.message}" }
      }
    }

    onBackPressedDispatcher.addCallback(
      this,
      object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
          val wv = webView
          if (wv != null && webCanGoBack) {
            dispatchMessageToWeb(JSONObject().put("type", "BQQU_HARDWARE_BACK"))
          } else if (wv != null && wv.canGoBack()) {
            wv.goBack()
          } else {
            flushPendingState()
            isEnabled = false
            onBackPressedDispatcher.onBackPressed()
          }
        }
      }
    )

    setContent {
      MyApplicationTheme {
        Box(
          modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF0F2942))
            .safeDrawingPadding()
        ) {
          AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { ctx -> createHardenedWebView(ctx).also { webView = it } }
          )

          if (!isReady && loadError == null) {
            Box(
              modifier = Modifier
                .fillMaxSize()
                .background(Color(0xFF0F2942)),
              contentAlignment = Alignment.Center
            ) {
              Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(
                  text = "BQQU SMART",
                  color = Color.White,
                  fontSize = 24.sp,
                  fontWeight = FontWeight.Bold,
                  letterSpacing = 1.sp
                )
                Spacer(modifier = Modifier.height(6.dp))
                Text(
                  text = "Offline Agricultural Management · Local SQLite",
                  color = Color(0xFFCBD5E1),
                  fontSize = 12.sp
                )
                Spacer(modifier = Modifier.height(20.dp))
                CircularProgressIndicator(color = Color(0xFF22C55E))
              }
            }
          }

          loadError?.let { err ->
            Box(
              modifier = Modifier
                .fillMaxSize()
                .background(Color(0xFF0F2942)),
              contentAlignment = Alignment.Center
            ) {
              Text(
                text = err,
                color = MaterialTheme.colorScheme.errorContainer,
                fontSize = 14.sp
              )
            }
          }
        }
      }
    }
  }

  override fun onPause() {
    super.onPause()
    flushPendingState()
  }

  override fun onStop() {
    super.onStop()
    ioExecutor.execute { dbManager.checkpointWal() }
  }

  override fun onDestroy() {
    webView?.let { wv ->
      wv.removeJavascriptInterface("BqquAndroidHost")
      wv.stopLoading()
      wv.destroy()
    }
    webView = null
    printWebView?.destroy()
    printWebView = null
    ioExecutor.execute { dbManager.closeDatabase() }
    ioExecutor.shutdown()
    super.onDestroy()
  }

  @SuppressLint("SetJavaScriptEnabled")
  @Suppress("DEPRECATION")
  private fun createHardenedWebView(context: Context): WebView {
    return WebView(context).apply {
      layoutParams = ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT
      )
      settings.apply {
        javaScriptEnabled = true
        domStorageEnabled = true
        databaseEnabled = true
        allowFileAccess = false
        allowContentAccess = false
        allowFileAccessFromFileURLs = false
        allowUniversalAccessFromFileURLs = false
        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        cacheMode = WebSettings.LOAD_NO_CACHE
        setGeolocationEnabled(true)
        mediaPlaybackRequiresUserGesture = false
        builtInZoomControls = false
        displayZoomControls = false
        setSupportZoom(false)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          safeBrowsingEnabled = false
        }
      }

      addJavascriptInterface(NativeJsBridge(), "BqquAndroidHost")

      webViewClient = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
          val url = request?.url?.toString()
          return !BqquWebViewSecurity.isAllowedWebViewUrl(url)
        }

        override fun shouldInterceptRequest(
          view: WebView?,
          request: WebResourceRequest?
        ): WebResourceResponse? {
          val uri = request?.url ?: return forbiddenResponse()
          val urlStr = uri.toString()
          if (!BqquWebViewSecurity.isAllowedWebViewUrl(urlStr)) {
            return forbiddenResponse()
          }
          val assetPath = BqquWebViewSecurity.resolveSafeWebAppAssetPath(uri.path)
            ?: return forbiddenResponse()
          return serveLocalAsset(assetPath)
        }

        override fun onPageFinished(view: WebView?, url: String?) {
          super.onPageFinished(view, url)
          isReady = true
        }
      }

      webChromeClient = object : WebChromeClient() {
        override fun onPermissionRequest(request: PermissionRequest?) {
          val req = request ?: return
          val origin = req.origin?.toString()
          if (!BqquWebViewSecurity.isAllowedWebViewUrl(origin)) {
            req.deny()
            return
          }
          val wantsCamera = req.resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)
          if (!wantsCamera) {
            req.deny()
            return
          }
          if (ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.CAMERA) ==
            PackageManager.PERMISSION_GRANTED
          ) {
            req.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
          } else {
            mainHandler.post {
              showPermissionRationale(
                title = "Camera Permission",
                message = "BQQU SMART uses the device camera offline solely to capture field evidence photos and scan M11 batch QR codes."
              ) { proceed ->
                if (proceed) {
                  pendingCameraPermissionRequest = req
                  cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
                } else {
                  req.deny()
                }
              }
            }
          }
        }

        override fun onGeolocationPermissionsShowPrompt(
          origin: String?,
          callback: GeolocationPermissions.Callback?
        ) {
          if (callback == null || !BqquWebViewSecurity.isAllowedWebViewUrl(origin)) {
            callback?.invoke(origin, false, false)
            return
          }
          if (hasLocationPermission()) {
            callback.invoke(origin, true, false)
          } else {
            pendingGeoOrigin = origin
            pendingGeoCallback = callback
            locationPermissionLauncher.launch(
              arrayOf(
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION
              )
            )
          }
        }

        override fun onShowFileChooser(
          webView: WebView?,
          filePathCallback: ValueCallback<Array<Uri>>?,
          fileChooserParams: FileChooserParams?
        ): Boolean {
          pendingFileChooserCallback?.onReceiveValue(null)
          pendingFileChooserCallback = filePathCallback
          val accepts = fileChooserParams?.acceptTypes?.filter { it.isNotBlank() }?.toTypedArray()
          val mimeTypes = if (accepts.isNullOrEmpty()) arrayOf("*/*") else arrayOf("*/*")
          fileChooserLauncher.launch(mimeTypes)
          return true
        }
      }

      loadUrl("${BqquWebViewSecurity.TRUSTED_ORIGIN}/index.html")
    }
  }

  private fun serveLocalAsset(assetPath: String): WebResourceResponse {
    return try {
      val mime = BqquWebViewSecurity.mimeTypeForPath(assetPath)
      val encoding = if (BqquWebViewSecurity.isTextMime(mime)) "UTF-8" else null
      val headers = mapOf(
        "Cache-Control" to "no-store",
        "X-Content-Type-Options" to "nosniff",
        "X-Frame-Options" to "DENY"
      )
      if (assetPath == "webapp/index.html") {
        val html = assets.open(assetPath).bufferedReader(Charsets.UTF_8).use { it.readText() }
        val bridgeShim = """
          <script>
            window.ReactNativeWebView = {
              postMessage: function(msg) {
                if (window.BqquAndroidHost && typeof window.BqquAndroidHost.postMessage === 'function') {
                  window.BqquAndroidHost.postMessage(typeof msg === 'string' ? msg : JSON.stringify(msg));
                }
              }
            };
          </script>
        """.trimIndent()
        val patched = html.replaceFirst("<head>", "<head>\n$bridgeShim", ignoreCase = true)
        WebResourceResponse("text/html", "UTF-8", 200, "OK", headers, ByteArrayInputStream(patched.toByteArray(Charsets.UTF_8)))
      } else {
        val stream = assets.open(assetPath)
        WebResourceResponse(mime, encoding, 200, "OK", headers, stream)
      }
    } catch (_: Exception) {
      // SPA history fallback for extensionless routes
      if (!assetPath.substringAfterLast('/').contains('.')) {
        serveLocalAsset("webapp/index.html")
      } else {
        WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
      }
    }
  }

  private fun forbiddenResponse(): WebResourceResponse {
    return WebResourceResponse(
      "text/plain",
      "UTF-8",
      403,
      "Offline Mode: External Origin Blocked",
      mapOf("X-Offline-Policy" to "strict-local-only"),
      ByteArrayInputStream("Blocked by BQQU SMART offline origin policy.".toByteArray(Charsets.UTF_8))
    )
  }

  private inner class NativeJsBridge {
    @JavascriptInterface
    fun postMessage(rawJson: String) {
      try {
        val msg = JSONObject(rawJson)
        val type = msg.optString("type", "")
        val reqId = msg.optString("requestId", "").ifBlank { null }

        when (type) {
          "BQQU_NAV_STATE" -> {
            webCanGoBack = msg.optBoolean("canGoBack", false)
          }

          "BQQU_NAV_BACK_ACK" -> {
            val handled = msg.optBoolean("handled", false)
            if (!handled) {
              mainHandler.post {
                flushPendingState()
                finish()
              }
            }
          }

          "BQQU_WEBVIEW_READY" -> {
            ioExecutor.execute { pushNativeInitPayload() }
          }

          "BQQU_SAVE_STATE", "persist" -> {
            val revision = if (msg.has("revision") && !msg.isNull("revision")) msg.optInt("revision") else null
            // Step 1: Acknowledge bridge receipt (NOT durable commit yet)
            dispatchMessageToWeb(
              JSONObject()
                .put("type", "BQQU_BRIDGE_RECEIVED")
                .put("revision", revision ?: 0)
            )
            val stateObj = when (val rawState = msg.opt("state")) {
              is JSONObject -> rawState
              is String -> JSONObject(rawState)
              else -> null
            }
            val syncQueue = if (msg.has("syncQueue") && !msg.isNull("syncQueue")) msg.optString("syncQueue") else null
            if (stateObj == null) {
              dispatchMessageToWeb(
                JSONObject()
                  .put("type", "BQQU_STORAGE_ERROR")
                  .put("revision", revision ?: JSONObject.NULL)
                  .put("error", "Rejected empty state payload.")
              )
              return
            }
            ioExecutor.execute {
              try {
                val commit = dbManager.saveStateAtomic(stateObj, revision, syncQueue)
                // Step 2: Emit BQQU_SAVE_ACK strictly AFTER SQLite transaction commits
                dispatchMessageToWeb(
                  JSONObject()
                    .put("type", "BQQU_SAVE_ACK")
                    .put("revision", commit.revision)
                    .put("savedAt", commit.savedAt)
                    .put("checksum", commit.checksumSha256)
                    .put("mirrorOnly", false)
                )
              } catch (e: Exception) {
                dispatchMessageToWeb(
                  JSONObject()
                    .put("type", "BQQU_STORAGE_ERROR")
                    .put("revision", revision ?: JSONObject.NULL)
                    .put("error", e.message ?: "SQLite atomic commit failed.")
                )
              }
            }
          }

          "BQQU_KEYSTORE_GET" -> {
            ioExecutor.execute {
              try {
                val key = keystoreManager.getOrCreateVaultMasterKey()
                if (reqId != null) {
                  sendRpcSuccess(reqId, JSONObject().put("masterKey", key.masterKey).put("epoch", key.epoch))
                }
              } catch (e: Exception) {
                reqId?.let { sendRpcError(it, e.message ?: "Keystore unavailable.") }
              }
            }
          }

          "BQQU_KEYSTORE_ROTATE" -> {
            val nextKey = msg.optString("masterKey", "")
            val epoch = if (msg.has("epoch") && !msg.isNull("epoch")) msg.optInt("epoch") else null
            ioExecutor.execute {
              try {
                val rotated = keystoreManager.rotateMasterKey(nextKey, epoch)
                reqId?.let {
                  sendRpcSuccess(it, JSONObject().put("epoch", rotated.epoch))
                }
              } catch (e: Exception) {
                reqId?.let { sendRpcError(it, e.message ?: "Key rotation failed.") }
              }
            }
          }

          "BQQU_LOGOUT_CLEANUP" -> {
            ioExecutor.execute {
              dbManager.checkpointWal()
              reqId?.let { sendRpcSuccess(it, JSONObject().put("cleaned", true)) }
            }
          }

          "BQQU_AUTH_LOCKOUT_GET" -> {
            val uid = msg.optString("id", "")
            ioExecutor.execute {
              val rec = dbManager.getAuthLockout(uid)
              reqId?.let {
                sendRpcSuccess(
                  it,
                  JSONObject()
                    .put("userId", rec.userId)
                    .put("failedAttempts", rec.failedAttempts)
                    .put("cooldownUntil", rec.cooldownUntil)
                    .put("totalLockouts", rec.totalLockouts)
                    .put("lastFailedAt", rec.lastFailedAt)
                )
              }
            }
          }

          "BQQU_AUTH_LOCKOUT_SET" -> {
            val uid = msg.optString("id", "")
            val payloadStr = msg.optString("payload", "{}")
            ioExecutor.execute {
              try {
                val p = JSONObject(payloadStr)
                dbManager.setAuthLockout(
                  BqquDatabaseManager.AuthLockoutRecord(
                    userId = uid.ifBlank { p.optString("userId", "default") },
                    failedAttempts = p.optInt("failedAttempts", 0),
                    cooldownUntil = p.optLong("cooldownUntil", 0L),
                    totalLockouts = p.optInt("totalLockouts", 0),
                    lastFailedAt = p.optLong("lastFailedAt", System.currentTimeMillis())
                  )
                )
                reqId?.let { sendRpcSuccess(it, JSONObject().put("saved", true)) }
              } catch (e: Exception) {
                reqId?.let { sendRpcError(it, e.message ?: "Failed to persist lockout state.") }
              }
            }
          }

          "BQQU_AUTH_LOCKOUT_CLEAR" -> {
            val uid = msg.optString("id", "")
            ioExecutor.execute {
              dbManager.clearAuthLockout(uid)
              reqId?.let { sendRpcSuccess(it, JSONObject().put("cleared", true)) }
            }
          }

          "BQQU_SAVE_ATTACHMENT" -> {
            ioExecutor.execute {
              try {
                dbManager.saveAttachmentAtomic(
                  id = msg.getString("id"),
                  docId = msg.optString("docId", "unknown"),
                  fileName = msg.optString("fileName", "attachment.bin"),
                  mimeType = msg.optString("mimeType", "application/octet-stream"),
                  sizeBytes = msg.optLong("sizeBytes", 0L),
                  checksumSha256 = msg.optString("checksum", ""),
                  confidential = msg.optBoolean("confidential", false),
                  payload = msg.getString("payload")
                )
                reqId?.let { sendRpcSuccess(it, JSONObject().put("storageLayer", "NATIVE_FS")) }
              } catch (e: Exception) {
                reqId?.let { sendRpcError(it, e.message ?: "Atomic attachment write failed.") }
              }
            }
          }

          "BQQU_LOAD_ATTACHMENT" -> {
            val id = msg.optString("id", "")
            ioExecutor.execute {
              try {
                val att = dbManager.loadAttachment(id)
                if (att == null) {
                  reqId?.let { sendRpcSuccess(it, JSONObject().put("payload", JSONObject.NULL)) }
                } else {
                  reqId?.let {
                    sendRpcSuccess(
                      it,
                      JSONObject()
                        .put("id", att.id)
                        .put("fileName", att.fileName)
                        .put("mimeType", att.mimeType)
                        .put("sizeBytes", att.sizeBytes)
                        .put("checksum", att.checksumSha256)
                        .put("confidential", att.confidential)
                        .put("payload", att.payload)
                    )
                  }
                }
              } catch (e: Exception) {
                reqId?.let { sendRpcError(it, e.message ?: "Attachment read failed.") }
              }
            }
          }

          "BQQU_DELETE_ATTACHMENT" -> {
            val id = msg.optString("id", "")
            ioExecutor.execute {
              try {
                dbManager.deleteAttachment(id)
                reqId?.let { sendRpcSuccess(it, JSONObject().put("deleted", true)) }
              } catch (e: Exception) {
                reqId?.let { sendRpcError(it, e.message ?: "Attachment delete failed.") }
              }
            }
          }

          "BQQU_CLEANUP_ORPHAN_ATTACHMENTS" -> {
            val validArr = msg.optJSONArray("validIds") ?: JSONArray()
            val validSet = HashSet<String>(validArr.length())
            for (i in 0 until validArr.length()) {
              validSet.add(validArr.optString(i, ""))
            }
            ioExecutor.execute {
              try {
                val removed = dbManager.cleanupOrphanAttachments(validSet)
                reqId?.let { sendRpcSuccess(it, JSONObject().put("removedCount", removed)) }
              } catch (e: Exception) {
                reqId?.let { sendRpcError(it, e.message ?: "Orphan cleanup failed.") }
              }
            }
          }

          "BQQU_STORAGE_INFO", "BQQU_SQLITE_INTEGRITY" -> {
            ioExecutor.execute {
              try {
                val d = dbManager.runIntegrityDiagnostics()
                reqId?.let {
                  sendRpcSuccess(
                    it,
                    JSONObject()
                      .put("authority", "ANDROID_NATIVE_SQLITE_WAL")
                      .put("integrity", d.integrity)
                      .put("foreignKeyViolations", d.foreignKeyViolations)
                      .put("userVersion", d.userVersion)
                      .put("dbSizeBytes", d.dbSizeBytes)
                      .put("locationsCount", d.locationsCount)
                      .put("attachmentCount", d.attachmentCount)
                      .put("quarantineCount", d.quarantineCount)
                      .put("installationId", d.installationId)
                      .put("boundOwnerUserId", d.boundOwnerUserId ?: JSONObject.NULL)
                      .put("offlineOnly", true)
                  )
                }
              } catch (e: Exception) {
                reqId?.let { sendRpcError(it, e.message ?: "Integrity check failed.") }
              }
            }
          }

          "BQQU_GET_INSTALLATION" -> {
            if (reqId == null) return
            ioExecutor.execute {
              try {
                val b = dbManager.getOrCreateInstallationBinding()
                sendRpcSuccess(
                  reqId,
                  JSONObject()
                    .put("installationId", b.installationId)
                    .put("deviceModel", b.deviceModel)
                    .put("ownerUserId", b.ownerUserId ?: JSONObject.NULL)
                    .put("boundAt", b.boundAt)
                    .put("appVersion", b.appVersion)
                    .put("updatedAt", b.updatedAt)
                )
              } catch (e: Exception) {
                sendRpcError(reqId, e.message ?: "Failed to read installation binding.")
              }
            }
          }

          "BQQU_BIND_OWNER" -> {
            if (reqId == null) return
            val ownerUserId = msg.optString("ownerUserId", "").trim()
            ioExecutor.execute {
              try {
                val b = dbManager.bindOwnerAccount(ownerUserId)
                sendRpcSuccess(
                  reqId,
                  JSONObject()
                    .put("installationId", b.installationId)
                    .put("deviceModel", b.deviceModel)
                    .put("ownerUserId", b.ownerUserId ?: JSONObject.NULL)
                    .put("boundAt", b.boundAt)
                    .put("appVersion", b.appVersion)
                    .put("updatedAt", b.updatedAt)
                )
              } catch (e: Exception) {
                sendRpcError(reqId, e.message ?: "Failed to bind local owner account.")
              }
            }
          }

          "BQQU_PICK_BACKUP_JSON" -> {
            if (reqId == null) return
            mainHandler.post {
              pendingPickJsonRequestId = reqId
              pickBackupJsonLauncher.launch(arrayOf("application/json", "*/*"))
            }
          }

          "BQQU_EXPORT_BACKUP_ZIP" -> {
            if (reqId == null) return
            val passphrase = msg.optString("passphrase", "").takeIf { it.isNotEmpty() }
            if (passphrase != null && passphrase.length < 8) {
              sendRpcError(reqId, "Backup encryption passphrase must be at least 8 characters.")
              return
            }
            val stamp = SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date())
            val ext = if (passphrase != null) "bqquenc" else "zip"
            val suggested = "bqqu_smart_backup_$stamp.$ext"
            mainHandler.post {
              pendingExportZipRequestId = reqId
              pendingExportZipFileName = suggested
              pendingExportZipPassphrase = passphrase
              exportBackupZipLauncher.launch(suggested)
            }
          }

          "BQQU_IMPORT_BACKUP_ZIP" -> {
            if (reqId == null) return
            val passphrase = msg.optString("passphrase", "").takeIf { it.isNotEmpty() }
            mainHandler.post {
              AlertDialog.Builder(this@MainActivity)
                .setTitle("Verify & Restore Backup")
                .setMessage("Select a BQQU SMART .bqquenc (AES-256-GCM encrypted) or .zip backup archive. Checksums and SQLite integrity will be verified before restoring, with automatic rollback if anything fails.")
                .setPositiveButton("Select File") { _, _ ->
                  pendingImportZipRequestId = reqId
                  pendingImportZipPassphrase = passphrase
                  importBackupZipLauncher.launch(arrayOf("application/zip", "application/octet-stream", "*/*"))
                }
                .setNegativeButton("Cancel") { _, _ ->
                  pendingImportZipPassphrase = null
                  sendRpcError(reqId, "Backup restore cancelled.")
                }
                .show()
            }
          }

          "BQQU_GPS_CAPTURE" -> {
            if (reqId == null) return
            mainHandler.post {
              if (hasLocationPermission()) {
                captureOfflineGpsFix(reqId)
              } else {
                showPermissionRationale(
                  title = "Offline GPS Permission",
                  message = "BQQU SMART uses the device GPS receiver offline to record plot, irrigation gate, and field visit coordinates. No location data leaves this device."
                ) { proceed ->
                  if (proceed) {
                    pendingGpsRequestId = reqId
                    locationPermissionLauncher.launch(
                      arrayOf(
                        Manifest.permission.ACCESS_FINE_LOCATION,
                        Manifest.permission.ACCESS_COARSE_LOCATION
                      )
                    )
                  } else {
                    sendRpcError(reqId, "Location permission denied by operator.")
                  }
                }
              }
            }
          }

          "BQQU_SHARE_FILE" -> {
            val fileName = BqquWebViewSecurity.sanitizeFileName(msg.optString("fileName", "bqqu_export.txt"))
            val mime = msg.optString("mimeType", "application/octet-stream").substringBefore(';').trim()
            val title = msg.optString("title", fileName)
            val encoding = msg.optString("encoding", "utf8")
            val content = msg.optString("content", "")
            ioExecutor.execute {
              try {
                val shareDir = File(cacheDir, "shared").apply { mkdirs() }
                val outFile = File(shareDir, fileName)
                val bytes = if (encoding == "base64") {
                  val clean = content.substringAfter("base64,", content)
                  Base64.decode(clean, Base64.DEFAULT)
                } else {
                  content.toByteArray(Charsets.UTF_8)
                }
                outFile.writeBytes(bytes)
                val uri = FileProvider.getUriForFile(this@MainActivity, "${packageName}.fileprovider", outFile)
                mainHandler.post {
                  val intent = Intent(Intent.ACTION_SEND).apply {
                    setType(mime.ifBlank { "*/*" })
                    putExtra(Intent.EXTRA_STREAM, uri)
                    putExtra(Intent.EXTRA_SUBJECT, title)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                  }
                  startActivity(Intent.createChooser(intent, "Share $title"))
                }
                reqId?.let { sendRpcSuccess(it, JSONObject().put("shared", true).put("fileName", fileName)) }
              } catch (e: Exception) {
                reqId?.let { sendRpcError(it, e.message ?: "Share failed.") }
              }
            }
          }

          "BQQU_PRINT_HTML" -> {
            val html = msg.optString("html", "")
            val title = msg.optString("title", "BQQU SMART Report")
            mainHandler.post {
              printHtmlDocument(title, html)
              reqId?.let { sendRpcSuccess(it, JSONObject().put("printed", true)) }
            }
          }
        }
      } catch (_: Exception) {
        // Ignore malformed messages without crashing host
      }
    }
  }

  private fun pushNativeInitPayload() {
    try {
      val key = keystoreManager.getOrCreateVaultMasterKey()
      val stateObj = dbManager.readHydratedStateObject()
      val queueArr = dbManager.readSyncQueueArray()
      val initMsg = JSONObject()
        .put("type", "BQQU_NATIVE_INIT")
        .put("vaultMasterKey", key.masterKey)
        .put("vaultKeyEpoch", key.epoch)
        .put("authority", "ANDROID_NATIVE_SQLITE_WAL")
        .put("offlineOnly", true)
        .put("syncQueue", queueArr)
      if (stateObj != null) {
        initMsg.put("state", stateObj)
      }
      dbManager.lastRecoveryNote?.let { initMsg.put("recoveryNote", it) }
      dispatchMessageToWeb(initMsg)
    } catch (e: Exception) {
      dispatchMessageToWeb(
        JSONObject()
          .put("type", "BQQU_STORAGE_ERROR")
          .put("error", "Native init failed: ${e.message}")
      )
    }
  }

  private fun hasLocationPermission(): Boolean {
    return ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) ==
      PackageManager.PERMISSION_GRANTED ||
      ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) ==
      PackageManager.PERMISSION_GRANTED
  }

  @SuppressLint("MissingPermission")
  @Suppress("DEPRECATION")
  private fun captureOfflineGpsFix(requestId: String) {
    val lm = getSystemService(Context.LOCATION_SERVICE) as? LocationManager
    if (lm == null) {
      sendRpcError(requestId, "Android LocationManager unavailable on this device.")
      return
    }
    val provider = when {
      lm.isProviderEnabled(LocationManager.GPS_PROVIDER) -> LocationManager.GPS_PROVIDER
      lm.isProviderEnabled(LocationManager.PASSIVE_PROVIDER) -> LocationManager.PASSIVE_PROVIDER
      else -> null
    }
    if (provider == null) {
      sendRpcError(requestId, "GPS is disabled. Enable device Location / GPS or enter coordinates manually.")
      return
    }

    val deliver = { loc: Location ->
      sendRpcSuccess(
        requestId,
        JSONObject()
          .put("latitude", loc.latitude)
          .put("longitude", loc.longitude)
          .put("accuracy", loc.accuracy.toDouble())
          .put("provider", loc.provider ?: provider)
      )
    }

    val lastKnown = runCatching { lm.getLastKnownLocation(LocationManager.GPS_PROVIDER) }.getOrNull()
      ?: runCatching { lm.getLastKnownLocation(LocationManager.PASSIVE_PROVIDER) }.getOrNull()
    if (lastKnown != null && System.currentTimeMillis() - lastKnown.time < 5 * 60 * 1000L) {
      deliver(lastKnown)
      return
    }

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val cancel = CancellationSignal()
      mainHandler.postDelayed({ cancel.cancel() }, 10_000L)
      lm.getCurrentLocation(provider, cancel, mainExecutor) { loc ->
        if (loc != null) {
          deliver(loc)
        } else if (lastKnown != null) {
          deliver(lastKnown)
        } else {
          sendRpcError(requestId, "No offline GPS satellite fix acquired within 10s (move outdoors or enter manually).")
        }
      }
    } else {
      var settled = false
      val listener = object : LocationListener {
        override fun onLocationChanged(location: Location) {
          if (settled) return
          settled = true
          deliver(location)
        }
      }
      lm.requestSingleUpdate(provider, listener, Looper.getMainLooper())
      mainHandler.postDelayed({
        if (!settled) {
          settled = true
          lm.removeUpdates(listener)
          if (lastKnown != null) {
            deliver(lastKnown)
          } else {
            sendRpcError(requestId, "No offline GPS satellite fix acquired within 10s.")
          }
        }
      }, 10_000L)
    }
  }

  private fun printHtmlDocument(title: String, html: String) {
    val pwv = WebView(this)
    pwv.settings.allowFileAccess = false
    pwv.settings.allowContentAccess = false
    pwv.webViewClient = object : WebViewClient() {
      override fun onPageFinished(view: WebView, url: String) {
        val pm = getSystemService(Context.PRINT_SERVICE) as PrintManager
        val adapter = view.createPrintDocumentAdapter(title)
        pm.print(title, adapter, PrintAttributes.Builder().build())
      }
    }
    printWebView = pwv
    pwv.loadDataWithBaseURL(BqquWebViewSecurity.TRUSTED_ORIGIN, html, "text/html", "UTF-8", null)
  }

  private fun showPermissionRationale(title: String, message: String, onDecision: (Boolean) -> Unit) {
    AlertDialog.Builder(this)
      .setTitle(title)
      .setMessage(message)
      .setPositiveButton("Allow") { _, _ -> onDecision(true) }
      .setNegativeButton("Not Now") { _, _ -> onDecision(false) }
      .setCancelable(false)
      .show()
  }

  private fun flushPendingState() {
    dispatchMessageToWeb(JSONObject().put("type", "BQQU_REQUEST_FLUSH"))
  }

  private fun sendRpcSuccess(requestId: String, payload: JSONObject) {
    payload.put("type", "BQQU_RPC_RESPONSE")
    payload.put("requestId", requestId)
    payload.put("ok", true)
    dispatchMessageToWeb(payload)
  }

  private fun sendRpcError(requestId: String, error: String) {
    dispatchMessageToWeb(
      JSONObject()
        .put("type", "BQQU_RPC_RESPONSE")
        .put("requestId", requestId)
        .put("ok", false)
        .put("error", error)
    )
  }

  private fun dispatchMessageToWeb(payload: JSONObject) {
    val quoted = JSONObject.quote(payload.toString())
    val js = "window.dispatchEvent(new MessageEvent('message', { data: $quoted, origin: '${BqquWebViewSecurity.TRUSTED_ORIGIN}' }));"
    mainHandler.post {
      webView?.evaluateJavascript(js, null)
    }
  }
}
