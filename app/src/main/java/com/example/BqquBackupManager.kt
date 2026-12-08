package com.example

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.GeneralSecurityException
import java.security.SecureRandom
import java.util.Arrays
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream
import javax.crypto.Cipher
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec
import org.json.JSONObject

/**
 * Atomic, SHA-256 verified ZIP & optional PBKDF2-SHA256 + AES-256-GCM encrypted
 * Backup & Restore Engine with automatic rollback on failure (P0-03, P0-04).
 *
 * Unencrypted bundle layout (V1 `.zip`):
 * - `manifest.json` (format, version, schemaVersion, createdAt, dbSha256, attachments map)
 * - `bqqu_smart.sqlite` (consistent checkpointed SQLite snapshot)
 * - `attachments/<file>` (all encrypted/local attachment blobs)
 *
 * Encrypted envelope layout (V2 `.bqquenc`, 42-byte header bound as GCM AAD):
 * - bytes 0..7   : ASCII magic `"BQQUENC2"`
 * - bytes 8..9   : uint16 BE envelope version (`2`)
 * - bytes 10..13 : uint32 BE PBKDF2-HMAC-SHA256 iterations (`120_000`)
 * - bytes 14..29 : 16-byte CSPRNG salt
 * - bytes 30..41 : 12-byte CSPRNG GCM IV
 * - bytes 42..N  : AES-256-GCM ciphertext || 16-byte authentication tag
 */
class BqquBackupManager(
  private val context: Context,
  private val dbManager: BqquDatabaseManager
) {
  companion object {
    const val FORMAT_ID = "BQQU_SMART_BACKUP_ZIP_V1"
    const val ENCRYPTED_FORMAT_ID = "BQQU_SMART_ENCRYPTED_BACKUP_V2"
    private val ENVELOPE_MAGIC = "BQQUENC2".toByteArray(Charsets.US_ASCII)
    private const val ENVELOPE_VERSION: Short = 2
    private const val PBKDF2_ITERATIONS = 120_000
    private const val MIN_PBKDF2_ITERATIONS = 100_000
    private const val MAX_PBKDF2_ITERATIONS = 2_000_000
    private const val SALT_BYTES = 16
    private const val IV_BYTES = 12
    private const val HEADER_BYTES = 8 + 2 + 4 + SALT_BYTES + IV_BYTES // 42 bytes
    private const val GCM_TAG_BITS = 128
    private const val KEY_BITS = 256
    private const val MIN_PASSPHRASE_LENGTH = 8
    private const val MAX_UNCOMPRESSED_BYTES = 256L * 1024L * 1024L

    fun isEncryptedEnvelope(data: ByteArray): Boolean {
      if (data.size < HEADER_BYTES + (GCM_TAG_BITS / 8)) return false
      for (i in ENVELOPE_MAGIC.indices) {
        if (data[i] != ENVELOPE_MAGIC[i]) return false
      }
      return true
    }

    fun encryptBackupEnvelope(plainZipBytes: ByteArray, passphrase: String): ByteArray {
      require(passphrase.length >= MIN_PASSPHRASE_LENGTH) {
        "Backup encryption passphrase must be at least $MIN_PASSPHRASE_LENGTH characters."
      }
      val rng = SecureRandom()
      val salt = ByteArray(SALT_BYTES).also { rng.nextBytes(it) }
      val iv = ByteArray(IV_BYTES).also { rng.nextBytes(it) }

      val header = ByteBuffer.allocate(HEADER_BYTES)
        .order(ByteOrder.BIG_ENDIAN)
        .put(ENVELOPE_MAGIC)
        .putShort(ENVELOPE_VERSION)
        .putInt(PBKDF2_ITERATIONS)
        .put(salt)
        .put(iv)
        .array()

      val passChars = passphrase.toCharArray()
      val spec = PBEKeySpec(passChars, salt, PBKDF2_ITERATIONS, KEY_BITS)
      var rawKey: ByteArray? = null
      return try {
        val factory = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
        rawKey = factory.generateSecret(spec).encoded
        val keySpec = SecretKeySpec(rawKey, "AES")
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, keySpec, GCMParameterSpec(GCM_TAG_BITS, iv))
        cipher.updateAAD(header)
        val cipherText = cipher.doFinal(plainZipBytes)
        ByteArray(header.size + cipherText.size).also { out ->
          System.arraycopy(header, 0, out, 0, header.size)
          System.arraycopy(cipherText, 0, out, header.size, cipherText.size)
        }
      } finally {
        spec.clearPassword()
        Arrays.fill(passChars, '\u0000')
        rawKey?.let { Arrays.fill(it, 0.toByte()) }
      }
    }

    fun decryptBackupEnvelope(envelopeBytes: ByteArray, passphrase: String): ByteArray {
      require(isEncryptedEnvelope(envelopeBytes)) {
        "Input is not a valid $ENCRYPTED_FORMAT_ID encrypted backup envelope."
      }
      require(passphrase.isNotEmpty()) {
        "This backup archive is encrypted. Enter the backup passphrase and try again."
      }
      val header = envelopeBytes.copyOfRange(0, HEADER_BYTES)
      val buf = ByteBuffer.wrap(header).order(ByteOrder.BIG_ENDIAN)
      buf.position(ENVELOPE_MAGIC.size)
      val version = buf.short
      require(version == ENVELOPE_VERSION) {
        "Unsupported encrypted backup envelope version: v$version."
      }
      val iterations = buf.int
      require(iterations in MIN_PBKDF2_ITERATIONS..MAX_PBKDF2_ITERATIONS) {
        "Invalid PBKDF2 iteration count in backup header: $iterations."
      }
      val salt = ByteArray(SALT_BYTES).also { buf.get(it) }
      val iv = ByteArray(IV_BYTES).also { buf.get(it) }

      val passChars = passphrase.toCharArray()
      val spec = PBEKeySpec(passChars, salt, iterations, KEY_BITS)
      var rawKey: ByteArray? = null
      return try {
        val factory = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
        rawKey = factory.generateSecret(spec).encoded
        val keySpec = SecretKeySpec(rawKey, "AES")
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, keySpec, GCMParameterSpec(GCM_TAG_BITS, iv))
        cipher.updateAAD(header)
        cipher.doFinal(envelopeBytes, HEADER_BYTES, envelopeBytes.size - HEADER_BYTES)
      } catch (e: GeneralSecurityException) {
        throw IllegalArgumentException(
          "Decryption failed: wrong backup passphrase or backup archive was tampered/corrupted.",
          e
        )
      } finally {
        spec.clearPassword()
        Arrays.fill(passChars, '\u0000')
        rawKey?.let { Arrays.fill(it, 0.toByte()) }
      }
    }
  }

  data class BackupExportResult(
    val fileName: String,
    val sizeBytes: Long,
    val sha256: String,
    val attachmentCount: Int,
    val schemaVersion: Int,
    val encrypted: Boolean,
    val format: String
  )

  data class BackupRestoreResult(
    val restoredRevision: Int,
    val attachmentCount: Int,
    val schemaVersion: Int,
    val encrypted: Boolean,
    val message: String
  )

  fun exportBackupZip(
    outputStream: OutputStream,
    fileName: String,
    passphrase: String? = null
  ): BackupExportResult {
    val cleanPass = passphrase?.takeIf { it.isNotEmpty() }
    if (cleanPass != null) {
      require(cleanPass.length >= MIN_PASSPHRASE_LENGTH) {
        "Backup encryption passphrase must be at least $MIN_PASSPHRASE_LENGTH characters."
      }
    }

    val stageDir = File(context.cacheDir, "backup_export_${System.currentTimeMillis()}")
    stageDir.mkdirs()
    val tmpZip = File(stageDir, "bundle.zip.tmp")
    val dbSnapshot = File(stageDir, BqquDatabaseManager.DB_NAME)

    try {
      val diag = dbManager.runIntegrityDiagnostics()
      check(diag.integrity.equals("ok", ignoreCase = true)) {
        "Cannot export backup: SQLite integrity check returned '${diag.integrity}'."
      }

      // Close cleanly to ensure zero uncommitted WAL frames during binary copy, then reopen
      synchronized(dbManager) {
        dbManager.closeDatabase()
        dbManager.dbFile.copyTo(dbSnapshot, overwrite = true)
        dbManager.ensureOpen()
      }

      val dbBytes = dbSnapshot.readBytes()
      val dbSha = BqquWebViewSecurity.sha256Hex(dbBytes)

      val attHashes = JSONObject()
      val attFiles = dbManager.attachmentsDir.listFiles()
        ?.filter { it.isFile && !it.name.endsWith(".tmp") }
        ?.sortedBy { it.name }
        ?: emptyList()

      ZipOutputStream(BufferedOutputStream(FileOutputStream(tmpZip))).use { zos ->
        zos.putNextEntry(ZipEntry(BqquDatabaseManager.DB_NAME))
        zos.write(dbBytes)
        zos.closeEntry()

        for (af in attFiles) {
          val bytes = af.readBytes()
          attHashes.put(af.name, BqquWebViewSecurity.sha256Hex(bytes))
          zos.putNextEntry(ZipEntry("attachments/${af.name}"))
          zos.write(bytes)
          zos.closeEntry()
        }

        val manifest = JSONObject().apply {
          put("format", FORMAT_ID)
          put("appVersion", BuildConfig.VERSION_NAME)
          put("schemaVersion", diag.userVersion)
          put("createdAt", System.currentTimeMillis())
          put("installationId", diag.installationId)
          put("boundOwnerUserId", diag.boundOwnerUserId ?: JSONObject.NULL)
          put("dbFile", BqquDatabaseManager.DB_NAME)
          put("dbSizeBytes", dbBytes.size)
          put("dbSha256", dbSha)
          put("locationsCount", diag.locationsCount)
          put("attachmentCount", attFiles.size)
          put("attachments", attHashes)
        }
        val manifestBytes = manifest.toString(2).toByteArray(Charsets.UTF_8)
        zos.putNextEntry(ZipEntry("manifest.json"))
        zos.write(manifestBytes)
        zos.closeEntry()
      }

      val plainZipBytes = tmpZip.readBytes()
      val finalBytes = if (cleanPass != null) {
        encryptBackupEnvelope(plainZipBytes, cleanPass)
      } else {
        plainZipBytes
      }
      val finalSha = BqquWebViewSecurity.sha256Hex(finalBytes)
      outputStream.write(finalBytes)
      outputStream.flush()

      val isEncrypted = cleanPass != null
      return BackupExportResult(
        fileName = fileName,
        sizeBytes = finalBytes.size.toLong(),
        sha256 = finalSha,
        attachmentCount = attFiles.size,
        schemaVersion = diag.userVersion,
        encrypted = isEncrypted,
        format = if (isEncrypted) ENCRYPTED_FORMAT_ID else FORMAT_ID
      )
    } finally {
      stageDir.deleteRecursively()
    }
  }

  /**
   * Auto-detects `BQQUENC2` encrypted backups (decrypting with PBKDF2-SHA256 + AES-256-GCM first),
   * then validates backup ZIP manifest, Zip-Slip paths, per-file SHA-256 checksums,
   * and SQLite `PRAGMA integrity_check` in an isolated staging folder before swapping into place.
   * Automatically rolls back to pre-restore snapshot if any step fails.
   */
  fun verifyAndRestoreBackupZip(
    inputStream: InputStream,
    passphrase: String? = null
  ): BackupRestoreResult {
    val stamp = System.currentTimeMillis()
    val stageDir = File(context.cacheDir, "backup_restore_stage_$stamp")
    val rollbackDir = File(context.cacheDir, "backup_rollback_$stamp")
    stageDir.mkdirs()
    rollbackDir.mkdirs()

    try {
      val rawBytes = inputStream.readBytes()
      require(rawBytes.isNotEmpty()) { "Selected backup file is empty." }

      val wasEncrypted = isEncryptedEnvelope(rawBytes)
      val zipBytes = if (wasEncrypted) {
        decryptBackupEnvelope(rawBytes, passphrase ?: "")
      } else {
        rawBytes
      }

      extractSafely(ByteArrayInputStream(zipBytes), stageDir)

      val manifestFile = File(stageDir, "manifest.json")
      require(manifestFile.exists()) { "Backup archive missing manifest.json." }
      val manifest = JSONObject(manifestFile.readText(Charsets.UTF_8))
      require(manifest.optString("format") == FORMAT_ID) {
        "Unsupported backup format: expected $FORMAT_ID."
      }
      val schemaVersion = manifest.optInt("schemaVersion", 0)
      require(schemaVersion in 1..BqquDatabaseManager.TARGET_USER_VERSION) {
        "Incompatible backup schema version: v$schemaVersion."
      }

      val stagedDb = File(stageDir, BqquDatabaseManager.DB_NAME)
      require(stagedDb.exists() && stagedDb.length() > 0L) {
        "Backup archive missing valid ${BqquDatabaseManager.DB_NAME}."
      }
      val expectedDbSha = manifest.optString("dbSha256", "")
      val actualDbSha = BqquWebViewSecurity.sha256Hex(stagedDb.readBytes())
      require(expectedDbSha.length == 64 && expectedDbSha.equals(actualDbSha, ignoreCase = true)) {
        "Database SHA-256 integrity mismatch: backup file appears corrupted or tampered."
      }

      // Verify every attachment checksum recorded in manifest
      val attMap = manifest.optJSONObject("attachments") ?: JSONObject()
      val stagedAttDir = File(stageDir, "attachments")
      var verifiedAttCount = 0
      val keys = attMap.keys()
      while (keys.hasNext()) {
        val name = keys.next()
        require(BqquWebViewSecurity.isSafeArchiveEntryName(name)) {
          "Unsafe attachment filename in manifest: $name"
        }
        val expectedSha = attMap.getString(name)
        val af = File(stagedAttDir, name)
        require(af.exists() && af.isFile) { "Missing attachment in backup archive: $name" }
        val actualSha = BqquWebViewSecurity.sha256Hex(af.readBytes())
        require(expectedSha.equals(actualSha, ignoreCase = true)) {
          "Attachment SHA-256 checksum mismatch for $name."
        }
        verifiedAttCount++
      }

      // Open staged SQLite database read-only and verify integrity + local_app_state
      val restoredRevision = SQLiteDatabase.openDatabase(
        stagedDb.absolutePath,
        null,
        SQLiteDatabase.OPEN_READONLY
      ).use { testDb ->
        val ic = testDb.rawQuery("PRAGMA integrity_check", null).use { c ->
          if (c.moveToFirst()) c.getString(0) else "error"
        }
        require(ic.equals("ok", ignoreCase = true)) {
          "Staged backup SQLite integrity_check failed: $ic"
        }
        testDb.rawQuery(
          "SELECT save_revision FROM local_app_state WHERE state_key = 'primary'",
          null
        ).use { c ->
          require(c.moveToFirst()) { "Staged backup missing primary application state row." }
          c.getInt(0)
        }
      }

      // Take pre-restore rollback snapshot & swap atomically
      val rollbackDb = File(rollbackDir, BqquDatabaseManager.DB_NAME)
      val rollbackAttDir = File(rollbackDir, "attachments").apply { mkdirs() }

      synchronized(dbManager) {
        dbManager.closeDatabase()
        if (dbManager.dbFile.exists()) {
          dbManager.dbFile.copyTo(rollbackDb, overwrite = true)
        }
        dbManager.attachmentsDir.listFiles()?.forEach { f ->
          if (f.isFile) f.copyTo(File(rollbackAttDir, f.name), overwrite = true)
        }

        try {
          File("${dbManager.dbFile.absolutePath}-wal").delete()
          File("${dbManager.dbFile.absolutePath}-shm").delete()
          stagedDb.copyTo(dbManager.dbFile, overwrite = true)

          dbManager.attachmentsDir.listFiles()?.forEach { it.delete() }
          dbManager.attachmentsDir.mkdirs()
          stagedAttDir.listFiles()?.forEach { f ->
            if (f.isFile) f.copyTo(File(dbManager.attachmentsDir, f.name), overwrite = true)
          }

          // Re-open & run post-restore verification
          dbManager.ensureOpen()
          val postDiag = dbManager.runIntegrityDiagnostics()
          check(postDiag.integrity.equals("ok", ignoreCase = true)) {
            "Post-restore integrity verification failed: ${postDiag.integrity}"
          }
        } catch (swapErr: Exception) {
          // Automatic rollback to pre-restore snapshot!
          dbManager.closeDatabase()
          File("${dbManager.dbFile.absolutePath}-wal").delete()
          File("${dbManager.dbFile.absolutePath}-shm").delete()
          if (rollbackDb.exists()) {
            rollbackDb.copyTo(dbManager.dbFile, overwrite = true)
          }
          dbManager.attachmentsDir.listFiles()?.forEach { it.delete() }
          rollbackAttDir.listFiles()?.forEach { f ->
            if (f.isFile) f.copyTo(File(dbManager.attachmentsDir, f.name), overwrite = true)
          }
          dbManager.ensureOpen()
          throw IllegalStateException("Restore failed and was rolled back safely: ${swapErr.message}", swapErr)
        }
      }

      val kind = if (wasEncrypted) "AES-256-GCM encrypted backup" else "SQLite backup ZIP"
      return BackupRestoreResult(
        restoredRevision = restoredRevision,
        attachmentCount = verifiedAttCount,
        schemaVersion = schemaVersion,
        encrypted = wasEncrypted,
        message = "Verified & restored $kind (rev $restoredRevision, $verifiedAttCount attachment(s)). Reloading state."
      )
    } finally {
      stageDir.deleteRecursively()
      rollbackDir.deleteRecursively()
    }
  }

  private fun extractSafely(inputStream: InputStream, destDir: File) {
    val canonicalDest = destDir.canonicalPath
    var totalExtracted = 0L
    val buffer = ByteArray(16384)
    ZipInputStream(BufferedInputStream(inputStream)).use { zis ->
      var entry = zis.nextEntry
      while (entry != null) {
        val name = entry.name
        require(BqquWebViewSecurity.isSafeArchiveEntryName(name)) {
          "Rejected unsafe archive entry path: $name"
        }
        val outFile = File(destDir, name)
        require(outFile.canonicalPath.startsWith(canonicalDest + File.separator)) {
          "Zip-Slip path traversal blocked for entry: $name"
        }
        if (entry.isDirectory) {
          outFile.mkdirs()
        } else {
          outFile.parentFile?.mkdirs()
          FileOutputStream(outFile).use { fos ->
            var read = zis.read(buffer)
            while (read > 0) {
              totalExtracted += read
              require(totalExtracted <= MAX_UNCOMPRESSED_BYTES) {
                "Backup archive exceeds maximum safe extracted size (256 MB)."
              }
              fos.write(buffer, 0, read)
              read = zis.read(buffer)
            }
          }
        }
        zis.closeEntry()
        entry = zis.nextEntry
      }
    }
  }
}
