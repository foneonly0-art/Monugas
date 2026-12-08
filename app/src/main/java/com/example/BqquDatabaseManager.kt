package com.example

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.os.Build
import java.io.File
import java.io.FileOutputStream
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

/**
 * Canonical single-source-of-truth local data authority for BQQU SMART (P0-02, P0-04, P1-03, P1-05, P1-10).
 *
 * Manages:
 * - Pre-seeded Oromia SQLite database (`bqqu_smart.sqlite`, 7,257 canonical locations, 12 directorates, 18 active departments)
 * - WAL mode + FULL synchronous durability + foreign key enforcement
 * - Controlled transactional schema migrations (`user_version` up to 8) with pre-migration backup snapshot
 * - Checksum-verified `local_app_state` (`primary` + `lkg`) with automatic corruption quarantine
 * - Atomic attachment persistence (`*.tmp` + fsync + rename + `local_attachments_meta`)
 * - Restart-resistant authentication lockout persistence (`local_auth_lockout`)
 */
class BqquDatabaseManager(private val context: Context) {
  companion object {
    const val DB_NAME = "bqqu_smart.sqlite"
    const val BUNDLED_DB_ASSET = "db/bqqu_smart.sqlite"
    const val TARGET_USER_VERSION = 9
    private const val STATE_KEY_PRIMARY = "primary"
    private const val STATE_KEY_LKG = "lkg"
    private const val STATE_KEY_QUEUE = "sync_queue"
  }

  val dbFile: File = context.getDatabasePath(DB_NAME)
  val attachmentsDir: File = File(context.filesDir, "bqqu_attachments")
  val quarantineDir: File = File(context.filesDir, "quarantine")
  private val migrationBackupDir: File = File(context.filesDir, "migration_backups")

  private var db: SQLiteDatabase? = null
  var lastRecoveryNote: String? = null
    private set

  data class SaveCommitResult(
    val revision: Int,
    val savedAt: Long,
    val checksumSha256: String,
    val byteLength: Int
  )

  data class AuthLockoutRecord(
    val userId: String,
    val failedAttempts: Int,
    val cooldownUntil: Long,
    val totalLockouts: Int,
    val lastFailedAt: Long
  )

  data class AttachmentPayload(
    val id: String,
    val fileName: String,
    val mimeType: String,
    val sizeBytes: Long,
    val checksumSha256: String,
    val confidential: Boolean,
    val payload: String
  )

  data class InstallationBinding(
    val installationId: String,
    val deviceModel: String,
    val ownerUserId: String?,
    val boundAt: Long,
    val appVersion: String,
    val updatedAt: Long
  )

  data class IntegrityDiagnostics(
    val integrity: String,
    val foreignKeyViolations: Int,
    val userVersion: Int,
    val dbSizeBytes: Long,
    val locationsCount: Int,
    val attachmentCount: Int,
    val quarantineCount: Int,
    val installationId: String,
    val boundOwnerUserId: String?
  )

  @Synchronized
  fun ensureOpen(): SQLiteDatabase {
    val existing = db
    if (existing != null && existing.isOpen) return existing

    attachmentsDir.mkdirs()
    quarantineDir.mkdirs()
    migrationBackupDir.mkdirs()
    dbFile.parentFile?.mkdirs()

    // Clean up any interrupted attachment temp files left after a crash
    cleanupTempAttachmentFiles()

    if (!dbFile.exists() || dbFile.length() == 0L) {
      seedDatabaseFromAssets()
    }

    var opened = openWithPragmas()
    val quickOk = try {
      opened.rawQuery("PRAGMA quick_check", null).use { c ->
        c.moveToFirst() && c.getString(0).equals("ok", ignoreCase = true)
      }
    } catch (_: Exception) {
      false
    }

    if (!quickOk) {
      opened.close()
      quarantineCorruptDatabase("quick_check_failed")
      seedDatabaseFromAssets()
      opened = openWithPragmas()
      lastRecoveryNote = "Corrupt SQLite database quarantined and recovered safely from baseline."
    }

    migrateIfNeeded(opened)
    db = opened
    return opened
  }

  @Synchronized
  fun closeDatabase() {
    try {
      db?.let {
        if (it.isOpen) {
          try {
            it.rawQuery("PRAGMA wal_checkpoint(TRUNCATE)", null).close()
          } catch (_: Exception) {
          }
          it.close()
        }
      }
    } finally {
      db = null
    }
  }

  @Synchronized
  fun checkpointWal() {
    val active = db ?: return
    if (!active.isOpen) return
    try {
      active.rawQuery("PRAGMA wal_checkpoint(PASSIVE)", null).close()
    } catch (_: Exception) {
    }
  }

  private fun openWithPragmas(): SQLiteDatabase {
    val opened = SQLiteDatabase.openDatabase(
      dbFile.absolutePath,
      null,
      SQLiteDatabase.OPEN_READWRITE or SQLiteDatabase.CREATE_IF_NECESSARY
    )
    opened.rawQuery("PRAGMA journal_mode = WAL", null).close()
    opened.execSQL("PRAGMA synchronous = FULL")
    opened.execSQL("PRAGMA foreign_keys = ON")
    opened.execSQL("PRAGMA busy_timeout = 5000")
    return opened
  }

  private fun seedDatabaseFromAssets() {
    val tmp = File(dbFile.parentFile, "$DB_NAME.seed.tmp")
    try {
      context.assets.open(BUNDLED_DB_ASSET).use { input ->
        FileOutputStream(tmp).use { out ->
          input.copyTo(out, bufferSize = 65536)
          out.fd.sync()
        }
      }
      if (dbFile.exists()) dbFile.delete()
      File("${dbFile.absolutePath}-wal").delete()
      File("${dbFile.absolutePath}-shm").delete()
      if (!tmp.renameTo(dbFile)) {
        tmp.copyTo(dbFile, overwrite = true)
        tmp.delete()
      }
    } catch (e: Exception) {
      tmp.delete()
      throw IllegalStateException("Failed to initialize bundled SQLite database: ${e.message}", e)
    }
  }

  private fun quarantineCorruptDatabase(reason: String) {
    val stamp = System.currentTimeMillis()
    val dest = File(quarantineDir, "corrupt_${reason}_$stamp.sqlite")
    if (dbFile.exists()) {
      dbFile.copyTo(dest, overwrite = true)
      dbFile.delete()
    }
    File("${dbFile.absolutePath}-wal").delete()
    File("${dbFile.absolutePath}-shm").delete()
  }

  private fun cleanupTempAttachmentFiles() {
    attachmentsDir.listFiles()?.forEach { f ->
      if (f.isFile && f.name.endsWith(".tmp")) {
        f.delete()
      }
    }
  }

  /**
   * Versioned, transaction-safe SQLite migration runner (P1-10) with pre-migration backup snapshot.
   */
  private fun migrateIfNeeded(database: SQLiteDatabase) {
    val currentVersion = database.rawQuery("PRAGMA user_version", null).use { c ->
      if (c.moveToFirst()) c.getInt(0) else 0
    }
    if (currentVersion >= TARGET_USER_VERSION) return

    // Create pre-migration safety snapshot
    val backupSnap = File(migrationBackupDir, "pre_v${currentVersion}_${System.currentTimeMillis()}.sqlite")
    try {
      database.rawQuery("PRAGMA wal_checkpoint(TRUNCATE)", null).close()
      if (dbFile.exists()) dbFile.copyTo(backupSnap, overwrite = true)
    } catch (_: Exception) {
    }

    val now = System.currentTimeMillis()
    database.beginTransaction()
    try {
      database.execSQL(
        """
        CREATE TABLE IF NOT EXISTS local_app_state (
          state_key TEXT PRIMARY KEY,
          schema_version INTEGER NOT NULL,
          save_revision INTEGER NOT NULL,
          saved_at INTEGER NOT NULL,
          checksum_sha256 TEXT NOT NULL,
          state_json TEXT NOT NULL
        )
        """.trimIndent()
      )
      database.execSQL(
        """
        CREATE TABLE IF NOT EXISTS local_attachments_meta (
          id TEXT PRIMARY KEY,
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          file_name TEXT NOT NULL,
          mime_type TEXT NOT NULL,
          size_bytes INTEGER NOT NULL,
          checksum_sha256 TEXT NOT NULL,
          confidential INTEGER NOT NULL DEFAULT 0,
          local_file_path TEXT,
          saved_at INTEGER NOT NULL
        )
        """.trimIndent()
      )
      database.execSQL(
        """
        CREATE TABLE IF NOT EXISTS local_auth_lockout (
          user_id TEXT PRIMARY KEY,
          failed_attempts INTEGER NOT NULL DEFAULT 0,
          cooldown_until INTEGER NOT NULL DEFAULT 0,
          total_lockouts INTEGER NOT NULL DEFAULT 0,
          last_failed_at INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL
        )
        """.trimIndent()
      )
      database.execSQL(
        """
        CREATE TABLE IF NOT EXISTS manual_config_standards (
          config_key TEXT PRIMARY KEY,
          category TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          checksum_sha256 TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        )
        """.trimIndent()
      )
      database.execSQL(
        """
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at INTEGER NOT NULL,
          checksum TEXT NOT NULL
        )
        """.trimIndent()
      )

      if (currentVersion < 8) {
        val hasInstDepts = database.rawQuery(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='institutional_departments'",
          null
        ).use { it.moveToFirst() }
        if (hasInstDepts) {
          database.execSQL(
            """
            UPDATE institutional_departments
            SET head_validation_status = 'ACTIVE_LOCAL_CONFIG',
                head_validation_note = 'Locally active under offline manual configuration',
                updated_at = ?
            WHERE head_validation_status = 'PENDING_DEPARTMENT_HEAD_SIGN_OFF'
            """.trimIndent(),
            arrayOf(now)
          )
        }
        val hasDecisions = database.rawQuery(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='institutional_decisions'",
          null
        ).use { it.moveToFirst() }
        if (hasDecisions) {
          database.execSQL(
            "CREATE TABLE IF NOT EXISTS legacy_institutional_decisions_archive AS SELECT *, 0 AS archived_at FROM institutional_decisions WHERE 0"
          )
          database.execSQL(
            "INSERT INTO legacy_institutional_decisions_archive SELECT *, ? FROM institutional_decisions",
            arrayOf(now)
          )
          database.execSQL("DELETE FROM institutional_decisions")
        }
        database.execSQL(
          "INSERT OR REPLACE INTO schema_migrations (version, name, applied_at, checksum) VALUES (8, '008_reconcile_departments_and_remove_decision_blockers', ?, ?)",
          arrayOf<Any>(now, BqquWebViewSecurity.sha256Hex("008_reconcile_departments_and_remove_decision_blockers".toByteArray()))
        )
      }

      if (currentVersion < 9) {
        database.execSQL(
          """
          CREATE TABLE IF NOT EXISTS local_installation_binding (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            installation_id TEXT NOT NULL UNIQUE,
            device_model TEXT NOT NULL,
            owner_user_id TEXT,
            bound_at INTEGER NOT NULL,
            app_version TEXT NOT NULL,
            updated_at INTEGER NOT NULL
          )
          """.trimIndent()
        )
        database.execSQL(
          "INSERT OR REPLACE INTO schema_migrations (version, name, applied_at, checksum) VALUES (9, '009_single_owner_and_device_binding', ?, ?)",
          arrayOf<Any>(now, BqquWebViewSecurity.sha256Hex("009_single_owner_and_device_binding".toByteArray()))
        )
      }

      database.execSQL("PRAGMA user_version = $TARGET_USER_VERSION")
      database.setTransactionSuccessful()
    } finally {
      database.endTransaction()
    }
  }

  /**
   * Loads validated `primary` state from SQLite, falling back to `lkg` (and quarantining corrupt JSON)
   * if checksum or JSON parsing fails. Automatically hydrates `locations` from the canonical
   * relational `locations` table when stored in compact mode.
   */
  @Synchronized
  fun readHydratedStateObject(): JSONObject? {
    val database = ensureOpen()
    val primary = readVerifiedStateRow(database, STATE_KEY_PRIMARY)
    val chosen = if (primary != null) {
      primary
    } else {
      val fallback = readVerifiedStateRow(database, STATE_KEY_LKG)
      if (fallback != null) {
        lastRecoveryNote = "Recovered automatically from last-known-good (LKG) SQLite snapshot."
      }
      fallback
    } ?: return null

    val locs = chosen.optJSONArray("locations")
    if (locs == null || locs.length() == 0) {
      chosen.put("locations", loadCanonicalLocationsArray(database))
    }
    return chosen
  }

  @Synchronized
  fun readSyncQueueArray(): JSONArray {
    val database = ensureOpen()
    return database.rawQuery(
      "SELECT state_json FROM local_app_state WHERE state_key = ?",
      arrayOf(STATE_KEY_QUEUE)
    ).use { c ->
      if (c.moveToFirst()) {
        try {
          JSONArray(c.getString(0))
        } catch (_: Exception) {
          JSONArray()
        }
      } else {
        JSONArray()
      }
    }
  }

  private fun readVerifiedStateRow(database: SQLiteDatabase, key: String): JSONObject? {
    return database.rawQuery(
      "SELECT state_json, checksum_sha256 FROM local_app_state WHERE state_key = ?",
      arrayOf(key)
    ).use { c ->
      if (!c.moveToFirst()) return null
      val raw = c.getString(0) ?: return null
      val expected = c.getString(1) ?: ""
      if (expected.length == 64) {
        val actual = BqquWebViewSecurity.sha256Hex(raw.toByteArray(Charsets.UTF_8))
        if (!actual.equals(expected, ignoreCase = true)) {
          File(quarantineDir, "corrupt_state_${key}_${System.currentTimeMillis()}.json")
            .writeText(raw, Charsets.UTF_8)
          return null
        }
      }
      try {
        val obj = JSONObject(raw)
        if (!obj.has("records") && !obj.has("users") && !obj.has("documents")) return null
        obj
      } catch (_: Exception) {
        File(quarantineDir, "corrupt_json_${key}_${System.currentTimeMillis()}.json")
          .writeText(raw, Charsets.UTF_8)
        null
      }
    }
  }

  private fun loadCanonicalLocationsArray(database: SQLiteDatabase): JSONArray {
    val arr = JSONArray()
    val hasTable = database.rawQuery(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='locations'",
      null
    ).use { it.moveToFirst() }
    if (!hasTable) return arr

    database.rawQuery(
      """
      SELECT id, code, official_code, name, english_name, afaan_oromo_name, level,
             administrative_type, parent_id, region_id, zone_id, woreda_id, kebele_id,
             path_json, depth, latitude, longitude, verification_status,
             coordinate_quality, boundary_quality, active, organization_unit_id,
             created_by_user_id, created_at, updated_at
      FROM locations
      """.trimIndent(),
      null
    ).use { c ->
      while (c.moveToNext()) {
        val o = JSONObject()
        o.put("id", c.getString(0))
        o.put("code", c.getString(1))
        if (!c.isNull(2)) o.put("officialCode", c.getString(2))
        o.put("name", c.getString(3))
        if (!c.isNull(4)) o.put("englishName", c.getString(4))
        if (!c.isNull(5)) o.put("afaanOromoName", c.getString(5))
        o.put("level", c.getString(6))
        if (!c.isNull(7)) o.put("administrativeType", c.getString(7))
        if (!c.isNull(8)) o.put("parentId", c.getString(8))
        if (!c.isNull(9)) o.put("regionId", c.getString(9))
        if (!c.isNull(10)) o.put("zoneId", c.getString(10))
        if (!c.isNull(11)) o.put("woredaId", c.getString(11))
        if (!c.isNull(12)) o.put("kebeleId", c.getString(12))
        val pathRaw = c.getString(13)
        o.put("path", try { JSONArray(pathRaw) } catch (_: Exception) { JSONArray() })
        o.put("depth", c.getInt(14))
        if (!c.isNull(15)) o.put("latitude", c.getDouble(15))
        if (!c.isNull(16)) o.put("longitude", c.getDouble(16))
        o.put("verificationStatus", c.getString(17))
        o.put("coordinateQuality", c.getString(18))
        o.put("boundaryQuality", c.getString(19))
        o.put("active", c.getInt(20) != 0)
        o.put("organizationUnitId", c.getString(21))
        o.put("createdByUserId", c.getString(22))
        o.put("createdAt", c.getLong(23))
        o.put("updatedAt", c.getLong(24))
        arr.put(o)
      }
    }
    return arr
  }

  /**
   * Transactionally saves validated `CentralAppState` to `local_app_state`, rotates prior valid
   * `primary` -> `lkg`, compacts duplicated static `locations` out of the JSON blob after syncing
   * any new/edited rows to the canonical relational `locations` table, and returns commit metadata
   * strictly AFTER SQLite commits with `PRAGMA synchronous = FULL`.
   */
  @Synchronized
  fun saveStateAtomic(
    stateObj: JSONObject,
    requestedRevision: Int?,
    syncQueueRaw: String?
  ): SaveCommitResult {
    require(stateObj.has("records") || stateObj.has("users") || stateObj.has("documents")) {
      "Rejected malformed state payload: missing core operational collections."
    }
    val database = ensureOpen()
    val now = System.currentTimeMillis()
    val schemaVersion = stateObj.optInt("schemaVersion", 6)
    val saveRevision = maxOf(requestedRevision ?: 0, stateObj.optInt("saveRevision", 1))

    // Detect if caller included new/custom locations vs the canonical relational table
    val incomingLocs = stateObj.optJSONArray("locations")
    val compactObj = JSONObject(stateObj.toString())
    if (incomingLocs != null && incomingLocs.length() > 0) {
      compactObj.put("locations", JSONArray())
      compactObj.put("locationsHydratedFromSqlite", true)
    }

    val serialized = compactObj.toString()
    val checksum = BqquWebViewSecurity.sha256Hex(serialized.toByteArray(Charsets.UTF_8))

    database.beginTransaction()
    try {
      // Sync any newly added or recently updated locations into canonical relational table
      if (incomingLocs != null && incomingLocs.length() > 0) {
        val dbLocCount = database.rawQuery("SELECT COUNT(*) FROM locations", null).use { c ->
          if (c.moveToFirst()) c.getInt(0) else 0
        }
        val latestUpdated = database.rawQuery("SELECT COALESCE(MAX(updated_at), 0) FROM locations", null).use { c ->
          if (c.moveToFirst()) c.getLong(0) else 0L
        }
        if (incomingLocs.length() != dbLocCount) {
          upsertLocationsDelta(database, incomingLocs, latestUpdated, forceMissing = true)
        } else {
          upsertLocationsDelta(database, incomingLocs, latestUpdated, forceMissing = false)
        }
      }

      // Rotate previous primary -> lkg atomically
      database.execSQL(
        """
        INSERT OR REPLACE INTO local_app_state (state_key, schema_version, save_revision, saved_at, checksum_sha256, state_json)
        SELECT ?, schema_version, save_revision, saved_at, checksum_sha256, state_json
        FROM local_app_state WHERE state_key = ?
        """.trimIndent(),
        arrayOf(STATE_KEY_LKG, STATE_KEY_PRIMARY)
      )

      val cv = ContentValues().apply {
        put("state_key", STATE_KEY_PRIMARY)
        put("schema_version", schemaVersion)
        put("save_revision", saveRevision)
        put("saved_at", now)
        put("checksum_sha256", checksum)
        put("state_json", serialized)
      }
      database.insertWithOnConflict("local_app_state", null, cv, SQLiteDatabase.CONFLICT_REPLACE)

      if (syncQueueRaw != null) {
        val qSha = BqquWebViewSecurity.sha256Hex(syncQueueRaw.toByteArray(Charsets.UTF_8))
        val qv = ContentValues().apply {
          put("state_key", STATE_KEY_QUEUE)
          put("schema_version", schemaVersion)
          put("save_revision", saveRevision)
          put("saved_at", now)
          put("checksum_sha256", qSha)
          put("state_json", syncQueueRaw)
        }
        database.insertWithOnConflict("local_app_state", null, qv, SQLiteDatabase.CONFLICT_REPLACE)
      }

      database.setTransactionSuccessful()
    } finally {
      database.endTransaction()
    }

    return SaveCommitResult(saveRevision, now, checksum, serialized.length)
  }

  private fun upsertLocationsDelta(
    database: SQLiteDatabase,
    locs: JSONArray,
    latestUpdatedAt: Long,
    forceMissing: Boolean
  ) {
    val existingIds = if (forceMissing) {
      HashSet<String>(8192).also { set ->
        database.rawQuery("SELECT id FROM locations", null).use { c ->
          while (c.moveToNext()) set.add(c.getString(0))
        }
      }
    } else null

    for (i in 0 until locs.length()) {
      val o = locs.optJSONObject(i) ?: continue
      val id = o.optString("id", "")
      if (id.isEmpty()) continue
      val upd = o.optLong("updatedAt", 0L)
      val needsWrite = upd > latestUpdatedAt || (existingIds != null && !existingIds.contains(id))
      if (!needsWrite) continue

      val cv = ContentValues().apply {
        put("id", id)
        put("code", o.optString("code", id))
        if (o.has("officialCode") && !o.isNull("officialCode")) put("official_code", o.optString("officialCode"))
        put("name", o.optString("name", id))
        if (o.has("englishName") && !o.isNull("englishName")) put("english_name", o.optString("englishName"))
        if (o.has("afaanOromoName") && !o.isNull("afaanOromoName")) put("afaan_oromo_name", o.optString("afaanOromoName"))
        put("level", o.optString("level", "KEBELE"))
        if (o.has("administrativeType") && !o.isNull("administrativeType")) put("administrative_type", o.optString("administrativeType"))
        if (o.has("parentId") && !o.isNull("parentId")) put("parent_id", o.optString("parentId"))
        if (o.has("regionId") && !o.isNull("regionId")) put("region_id", o.optString("regionId"))
        if (o.has("zoneId") && !o.isNull("zoneId")) put("zone_id", o.optString("zoneId"))
        if (o.has("woredaId") && !o.isNull("woredaId")) put("woreda_id", o.optString("woredaId"))
        if (o.has("kebeleId") && !o.isNull("kebeleId")) put("kebele_id", o.optString("kebeleId"))
        put("path_json", o.optJSONArray("path")?.toString() ?: "[\"$id\"]")
        put("depth", o.optInt("depth", 0))
        if (o.has("latitude") && !o.isNull("latitude")) put("latitude", o.optDouble("latitude"))
        if (o.has("longitude") && !o.isNull("longitude")) put("longitude", o.optDouble("longitude"))
        put("verification_status", o.optString("verificationStatus", "PROVISIONAL"))
        put("coordinate_quality", o.optString("coordinateQuality", "CENTROID_ESTIMATED"))
        put("boundary_quality", o.optString("boundaryQuality", "NONE"))
        put("active", if (o.optBoolean("active", true)) 1 else 0)
        put("organization_unit_id", o.optString("organizationUnitId", "org-oromia-bqqu"))
        put("created_by_user_id", o.optString("createdByUserId", "local-operator"))
        put("created_at", o.optLong("createdAt", System.currentTimeMillis()))
        put("updated_at", if (upd > 0) upd else System.currentTimeMillis())
      }
      database.insertWithOnConflict("locations", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    }
  }

  // ---------- P1-05: Restart-Resistant Authentication Lockout ----------

  @Synchronized
  fun getAuthLockout(userId: String): AuthLockoutRecord {
    val database = ensureOpen()
    return database.rawQuery(
      "SELECT failed_attempts, cooldown_until, total_lockouts, last_failed_at FROM local_auth_lockout WHERE user_id = ?",
      arrayOf(userId)
    ).use { c ->
      if (c.moveToFirst()) {
        AuthLockoutRecord(userId, c.getInt(0), c.getLong(1), c.getInt(2), c.getLong(3))
      } else {
        AuthLockoutRecord(userId, 0, 0L, 0, 0L)
      }
    }
  }

  @Synchronized
  fun setAuthLockout(record: AuthLockoutRecord) {
    val database = ensureOpen()
    val cv = ContentValues().apply {
      put("user_id", record.userId)
      put("failed_attempts", record.failedAttempts)
      put("cooldown_until", record.cooldownUntil)
      put("total_lockouts", record.totalLockouts)
      put("last_failed_at", record.lastFailedAt)
      put("updated_at", System.currentTimeMillis())
    }
    database.insertWithOnConflict("local_auth_lockout", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
  }

  @Synchronized
  fun clearAuthLockout(userId: String) {
    val database = ensureOpen()
    database.delete("local_auth_lockout", "user_id = ?", arrayOf(userId))
  }

  // ---------- P1-03: Atomic Attachment Storage & Metadata Consistency ----------

  @Synchronized
  fun saveAttachmentAtomic(
    id: String,
    docId: String,
    fileName: String,
    mimeType: String,
    sizeBytes: Long,
    checksumSha256: String,
    confidential: Boolean,
    payload: String
  ) {
    val safeId = BqquWebViewSecurity.sanitizeFileName(id, "att_${System.currentTimeMillis()}")
    val database = ensureOpen()
    attachmentsDir.mkdirs()

    val finalFile = File(attachmentsDir, "$safeId.blob")
    val tmpFile = File(attachmentsDir, "$safeId.blob.tmp")
    val bytes = payload.toByteArray(Charsets.UTF_8)

    try {
      FileOutputStream(tmpFile).use { out ->
        out.write(bytes)
        out.fd.sync()
      }
      if (finalFile.exists()) finalFile.delete()
      if (!tmpFile.renameTo(finalFile)) {
        tmpFile.copyTo(finalFile, overwrite = true)
        tmpFile.delete()
      }

      database.beginTransaction()
      try {
        val cv = ContentValues().apply {
          put("id", id)
          put("entity_type", "DOCUMENT")
          put("entity_id", docId)
          put("file_name", fileName)
          put("mime_type", mimeType)
          put("size_bytes", if (sizeBytes > 0) sizeBytes else bytes.size.toLong())
          put("checksum_sha256", checksumSha256)
          put("confidential", if (confidential) 1 else 0)
          put("local_file_path", finalFile.name)
          put("saved_at", System.currentTimeMillis())
        }
        database.insertWithOnConflict("local_attachments_meta", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
        database.setTransactionSuccessful()
      } finally {
        database.endTransaction()
      }
    } catch (e: Exception) {
      tmpFile.delete()
      finalFile.delete()
      throw e
    }
  }

  @Synchronized
  fun loadAttachment(id: String): AttachmentPayload? {
    val database = ensureOpen()
    return database.rawQuery(
      "SELECT file_name, mime_type, size_bytes, checksum_sha256, confidential, local_file_path FROM local_attachments_meta WHERE id = ?",
      arrayOf(id)
    ).use { c ->
      if (!c.moveToFirst()) return null
      val relName = c.getString(5) ?: return null
      if (!BqquWebViewSecurity.isSafeArchiveEntryName(relName)) return null
      val f = File(attachmentsDir, relName)
      if (!f.exists() || !f.isFile) return null
      AttachmentPayload(
        id = id,
        fileName = c.getString(0),
        mimeType = c.getString(1),
        sizeBytes = c.getLong(2),
        checksumSha256 = c.getString(3),
        confidential = c.getInt(4) != 0,
        payload = f.readText(Charsets.UTF_8)
      )
    }
  }

  @Synchronized
  fun deleteAttachment(id: String): Boolean {
    val database = ensureOpen()
    val fileName = database.rawQuery(
      "SELECT local_file_path FROM local_attachments_meta WHERE id = ?",
      arrayOf(id)
    ).use { c -> if (c.moveToFirst()) c.getString(0) else null }

    database.beginTransaction()
    try {
      database.delete("local_attachments_meta", "id = ?", arrayOf(id))
      database.setTransactionSuccessful()
    } finally {
      database.endTransaction()
    }
    if (fileName != null && BqquWebViewSecurity.isSafeArchiveEntryName(fileName)) {
      File(attachmentsDir, fileName).delete()
    }
    return true
  }

  @Synchronized
  fun cleanupOrphanAttachments(validIds: Set<String>): Int {
    val database = ensureOpen()
    val toDelete = mutableListOf<Pair<String, String?>>()
    database.rawQuery("SELECT id, local_file_path FROM local_attachments_meta", null).use { c ->
      while (c.moveToNext()) {
        val id = c.getString(0)
        if (!validIds.contains(id)) {
          toDelete.add(id to c.getString(1))
        }
      }
    }
    if (toDelete.isEmpty()) return 0
    database.beginTransaction()
    try {
      for ((id, _) in toDelete) {
        database.delete("local_attachments_meta", "id = ?", arrayOf(id))
      }
      database.setTransactionSuccessful()
    } finally {
      database.endTransaction()
    }
    for ((_, path) in toDelete) {
      if (path != null && BqquWebViewSecurity.isSafeArchiveEntryName(path)) {
        File(attachmentsDir, path).delete()
      }
    }
    return toDelete.size
  }

  @Synchronized
  fun getOrCreateInstallationBinding(): InstallationBinding {
    val database = ensureOpen()
    database.execSQL(
      """
      CREATE TABLE IF NOT EXISTS local_installation_binding (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        installation_id TEXT NOT NULL UNIQUE,
        device_model TEXT NOT NULL,
        owner_user_id TEXT,
        bound_at INTEGER NOT NULL,
        app_version TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
      """.trimIndent()
    )
    database.rawQuery(
      "SELECT installation_id, device_model, owner_user_id, bound_at, app_version, updated_at FROM local_installation_binding WHERE id = 1",
      null
    ).use { c ->
      if (c.moveToFirst()) {
        return InstallationBinding(
          installationId = c.getString(0),
          deviceModel = c.getString(1),
          ownerUserId = if (c.isNull(2)) null else c.getString(2),
          boundAt = c.getLong(3),
          appVersion = c.getString(4),
          updatedAt = c.getLong(5)
        )
      }
    }
    val now = System.currentTimeMillis()
    val installId = "bqqu-${UUID.randomUUID()}"
    val model = "${Build.MANUFACTURER ?: "Android"} ${Build.MODEL ?: "Device"}".trim()
    val cv = ContentValues().apply {
      put("id", 1)
      put("installation_id", installId)
      put("device_model", model)
      putNull("owner_user_id")
      put("bound_at", now)
      put("app_version", BuildConfig.VERSION_NAME)
      put("updated_at", now)
    }
    database.insertOrThrow("local_installation_binding", null, cv)
    return InstallationBinding(
      installationId = installId,
      deviceModel = model,
      ownerUserId = null,
      boundAt = now,
      appVersion = BuildConfig.VERSION_NAME,
      updatedAt = now
    )
  }

  @Synchronized
  fun bindOwnerAccount(ownerUserId: String): InstallationBinding {
    val trimmed = ownerUserId.trim()
    require(trimmed.isNotEmpty()) { "Local owner user ID cannot be blank." }
    val current = getOrCreateInstallationBinding()
    if (current.ownerUserId != null && current.ownerUserId != trimmed) {
      throw IllegalStateException(
        "This Android installation is already bound to local owner '${current.ownerUserId}'."
      )
    }
    val database = ensureOpen()
    val now = System.currentTimeMillis()
    database.beginTransaction()
    try {
      val cv = ContentValues().apply {
        put("owner_user_id", trimmed)
        put("app_version", BuildConfig.VERSION_NAME)
        put("updated_at", now)
      }
      database.update("local_installation_binding", cv, "id = 1", null)

      val hasUsers = database.rawQuery(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='users'",
        null
      ).use { it.moveToFirst() }
      if (hasUsers) {
        database.execSQL(
          "UPDATE users SET active = CASE WHEN id = ? THEN 1 ELSE 0 END",
          arrayOf<Any>(trimmed)
        )
      }
      database.setTransactionSuccessful()
    } finally {
      database.endTransaction()
    }
    return current.copy(
      ownerUserId = trimmed,
      appVersion = BuildConfig.VERSION_NAME,
      updatedAt = now
    )
  }

  @Synchronized
  fun runIntegrityDiagnostics(): IntegrityDiagnostics {
    val database = ensureOpen()
    val binding = getOrCreateInstallationBinding()
    val integrity = database.rawQuery("PRAGMA integrity_check", null).use { c ->
      if (c.moveToFirst()) c.getString(0) else "unknown"
    }
    var fkCount = 0
    database.rawQuery("PRAGMA foreign_key_check", null).use { c ->
      while (c.moveToNext()) fkCount++
    }
    val userVersion = database.rawQuery("PRAGMA user_version", null).use { c ->
      if (c.moveToFirst()) c.getInt(0) else 0
    }
    val locCount = database.rawQuery("SELECT COUNT(*) FROM locations", null).use { c ->
      if (c.moveToFirst()) c.getInt(0) else 0
    }
    val attCount = database.rawQuery("SELECT COUNT(*) FROM local_attachments_meta", null).use { c ->
      if (c.moveToFirst()) c.getInt(0) else 0
    }
    val qCount = quarantineDir.listFiles()?.count { it.isFile } ?: 0
    return IntegrityDiagnostics(
      integrity = integrity,
      foreignKeyViolations = fkCount,
      userVersion = userVersion,
      dbSizeBytes = dbFile.length(),
      locationsCount = locCount,
      attachmentCount = attCount,
      quarantineCount = qCount,
      installationId = binding.installationId,
      boundOwnerUserId = binding.ownerUserId
    )
  }
}
