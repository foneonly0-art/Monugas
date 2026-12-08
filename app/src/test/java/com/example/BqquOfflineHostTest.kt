package com.example

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * Native Kotlin unit tests verifying WebView strict origin security (P1-06),
 * safe asset resolution, Zip-Slip archive traversal defense, SHA-256 hashing,
 * and PBKDF2-SHA256 + AES-256-GCM encrypted backup V2 envelopes.
 */
class BqquOfflineHostTest {

  @Test
  fun allowedWebViewUrlAcceptsOnlyTrustedOriginAndAboutBlank() {
    assertTrue(BqquWebViewSecurity.isAllowedWebViewUrl("https://bqqu.local"))
    assertTrue(BqquWebViewSecurity.isAllowedWebViewUrl("https://bqqu.local/"))
    assertTrue(BqquWebViewSecurity.isAllowedWebViewUrl("https://bqqu.local/index.html"))
    assertTrue(BqquWebViewSecurity.isAllowedWebViewUrl("https://bqqu.local/assets/app.js"))
    assertTrue(BqquWebViewSecurity.isAllowedWebViewUrl("about:blank"))

    // Reject lookalikes, subdomains, HTTP, ports, userInfo, and dangerous schemes
    assertFalse(BqquWebViewSecurity.isAllowedWebViewUrl("https://bqqu.local.evil.com/"))
    assertFalse(BqquWebViewSecurity.isAllowedWebViewUrl("https://sub.bqqu.local/"))
    assertFalse(BqquWebViewSecurity.isAllowedWebViewUrl("http://bqqu.local/"))
    assertFalse(BqquWebViewSecurity.isAllowedWebViewUrl("https://bqqu.local:8443/"))
    assertFalse(BqquWebViewSecurity.isAllowedWebViewUrl("https://user:pass@bqqu.local/"))
    assertFalse(BqquWebViewSecurity.isAllowedWebViewUrl("javascript:alert(1)"))
    assertFalse(BqquWebViewSecurity.isAllowedWebViewUrl("file:///etc/passwd"))
    assertFalse(BqquWebViewSecurity.isAllowedWebViewUrl("content://com.example/secret"))
    assertFalse(BqquWebViewSecurity.isAllowedWebViewUrl("data:text/html,<h1>x</h1>"))
    assertFalse(BqquWebViewSecurity.isAllowedWebViewUrl(""))
    assertFalse(BqquWebViewSecurity.isAllowedWebViewUrl(null))
  }

  @Test
  fun assetPathResolutionBlocksTraversal() {
    assertEquals("webapp/index.html", BqquWebViewSecurity.resolveSafeWebAppAssetPath("/"))
    assertEquals("webapp/assets/index.js", BqquWebViewSecurity.resolveSafeWebAppAssetPath("/assets/index.js?v=1"))
    assertNull(BqquWebViewSecurity.resolveSafeWebAppAssetPath("/../db/bqqu_smart.sqlite"))
    assertNull(BqquWebViewSecurity.resolveSafeWebAppAssetPath("/assets/..\\secret"))
    assertNull(BqquWebViewSecurity.resolveSafeWebAppAssetPath("/assets/\u0000evil.js"))
  }

  @Test
  fun zipSlipArchiveGuardBlocksUnsafeEntries() {
    assertTrue(BqquWebViewSecurity.isSafeArchiveEntryName("manifest.json"))
    assertTrue(BqquWebViewSecurity.isSafeArchiveEntryName("attachments/att-123.blob"))
    assertFalse(BqquWebViewSecurity.isSafeArchiveEntryName("../evil.sqlite"))
    assertFalse(BqquWebViewSecurity.isSafeArchiveEntryName("attachments/../../evil"))
    assertFalse(BqquWebViewSecurity.isSafeArchiveEntryName("/etc/passwd"))
    assertFalse(BqquWebViewSecurity.isSafeArchiveEntryName("a\\b"))
    assertFalse(BqquWebViewSecurity.isSafeArchiveEntryName(""))
  }

  @Test
  fun sha256HexMatchesStandardVector() {
    assertEquals(
      "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
      BqquWebViewSecurity.sha256Hex("hello".toByteArray(Charsets.UTF_8))
    )
  }

  @Test
  fun encryptedBackupEnvelopeRoundTripsAndRejectsWrongPassphraseOrTamper() {
    val payload = "PK\u0003\u0004BQQU-SMART-SQLITE-BACKUP-PAYLOAD-OROMIA-2026".toByteArray(Charsets.UTF_8)
    val passphrase = "OromiaFieldBackup#2026"

    assertFalse(BqquBackupManager.isEncryptedEnvelope(payload))

    // Reject weak passphrases (< 8 chars)
    try {
      BqquBackupManager.encryptBackupEnvelope(payload, "short7!")
      fail("Expected short passphrase to be rejected")
    } catch (_: IllegalArgumentException) {
      // expected
    }

    // Encrypt twice and ensure distinct random salt & IV produce distinct ciphertexts
    val envA = BqquBackupManager.encryptBackupEnvelope(payload, passphrase)
    val envB = BqquBackupManager.encryptBackupEnvelope(payload, passphrase)
    assertTrue(BqquBackupManager.isEncryptedEnvelope(envA))
    assertTrue(BqquBackupManager.isEncryptedEnvelope(envB))
    assertFalse(envA.contentEquals(envB))

    // Decrypt with correct passphrase
    val restored = BqquBackupManager.decryptBackupEnvelope(envA, passphrase)
    assertArrayEquals(payload, restored)

    // Reject missing/empty passphrase
    try {
      BqquBackupManager.decryptBackupEnvelope(envA, "")
      fail("Expected empty passphrase to be rejected")
    } catch (_: IllegalArgumentException) {
      // expected
    }

    // Reject wrong passphrase
    try {
      BqquBackupManager.decryptBackupEnvelope(envA, "WrongPassphrase#9999")
      fail("Expected wrong passphrase to fail GCM verification")
    } catch (_: IllegalArgumentException) {
      // expected
    }

    // Reject 1-bit ciphertext tamper
    val tamperedCipher = envA.copyOf()
    tamperedCipher[tamperedCipher.size - 1] = (tamperedCipher[tamperedCipher.size - 1].toInt() xor 0x01).toByte()
    try {
      BqquBackupManager.decryptBackupEnvelope(tamperedCipher, passphrase)
      fail("Expected ciphertext tamper to fail GCM verification")
    } catch (_: IllegalArgumentException) {
      // expected
    }

    // Reject 1-bit header (AAD) tamper inside salt/iteration bytes
    val tamperedHeader = envA.copyOf()
    tamperedHeader[14] = (tamperedHeader[14].toInt() xor 0x01).toByte()
    try {
      BqquBackupManager.decryptBackupEnvelope(tamperedHeader, passphrase)
      fail("Expected header AAD tamper to fail GCM verification")
    } catch (_: IllegalArgumentException) {
      // expected
    }
  }
}
