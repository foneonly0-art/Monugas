package com.example

import java.net.URI
import java.security.MessageDigest

/**
 * Strict trusted-origin URL validation and safe offline asset resolution for the
 * BQQU SMART Android WebView container (P1-06).
 */
object BqquWebViewSecurity {
  const val TRUSTED_HOST = "bqqu.local"
  const val TRUSTED_ORIGIN = "https://bqqu.local"

  /**
   * Accepts ONLY exact `about:blank` or `https://bqqu.local/...` with default port
   * and no userInfo credentials. Rejects lookalikes (`bqqu.local.evil.com`),
   * subdomains, HTTP, non-standard ports, `file://`, `content://`, `javascript:`,
   * and `data:` top-level URLs.
   */
  fun isAllowedWebViewUrl(rawUrl: String?): Boolean {
    if (rawUrl.isNullOrBlank()) return false
    val trimmed = rawUrl.trim()
    if (trimmed == "about:blank") return true
    return try {
      val uri = URI(trimmed)
      val scheme = uri.scheme?.lowercase()
      val host = uri.host?.lowercase()
      scheme == "https" &&
        host == TRUSTED_HOST &&
        uri.port == -1 &&
        uri.rawUserInfo == null
    } catch (_: Exception) {
      false
    }
  }

  /**
   * Maps a trusted `https://bqqu.local/<path>` request to a normalized relative asset path
   * under `assets/webapp/`. Returns null on traversal attempts (`..`, backslash, null byte).
   */
  fun resolveSafeWebAppAssetPath(rawPath: String?): String? {
    val clean = (rawPath ?: "/").substringBefore('?').substringBefore('#')
    if (clean.contains('\u0000') || clean.contains('\\')) return null
    val trimmed = clean.trimStart('/')
    val candidate = if (trimmed.isEmpty()) "index.html" else trimmed
    val segments = candidate.split('/')
    for (seg in segments) {
      if (seg == ".." || seg == ".") return null
    }
    return "webapp/$candidate"
  }

  /**
   * Guards against Zip-Slip path traversal when extracting backup archives.
   */
  fun isSafeArchiveEntryName(entryName: String): Boolean {
    if (entryName.isBlank() || entryName.contains('\u0000') || entryName.contains('\\')) return false
    if (entryName.startsWith('/')) return false
    val segments = entryName.split('/')
    return segments.none { it == ".." || it == "." }
  }

  fun mimeTypeForPath(path: String): String {
    val lower = path.lowercase()
    return when {
      lower.endsWith(".html") || lower.endsWith(".htm") -> "text/html"
      lower.endsWith(".js") || lower.endsWith(".mjs") -> "application/javascript"
      lower.endsWith(".css") -> "text/css"
      lower.endsWith(".json") -> "application/json"
      lower.endsWith(".svg") -> "image/svg+xml"
      lower.endsWith(".png") -> "image/png"
      lower.endsWith(".jpg") || lower.endsWith(".jpeg") -> "image/jpeg"
      lower.endsWith(".webp") -> "image/webp"
      lower.endsWith(".woff2") -> "font/woff2"
      lower.endsWith(".woff") -> "font/woff"
      lower.endsWith(".ttf") -> "font/ttf"
      lower.endsWith(".csv") -> "text/csv"
      lower.endsWith(".txt") -> "text/plain"
      else -> "application/octet-stream"
    }
  }

  fun isTextMime(mime: String): Boolean {
    return mime.startsWith("text/") ||
      mime == "application/javascript" ||
      mime == "application/json" ||
      mime == "image/svg+xml"
  }

  fun sanitizeFileName(raw: String, fallback: String = "bqqu_export.dat"): String {
    val cleaned = raw.replace(Regex("[^A-Za-z0-9._-]"), "_").trim('_')
    if (cleaned.isEmpty() || cleaned == "." || cleaned == "..") return fallback
    return cleaned.take(120)
  }

  fun sha256Hex(bytes: ByteArray): String {
    val md = MessageDigest.getInstance("SHA-256")
    val digest = md.digest(bytes)
    val sb = StringBuilder(digest.size * 2)
    for (b in digest) {
      sb.append(String.format("%02x", b))
    }
    return sb.toString()
  }
}
