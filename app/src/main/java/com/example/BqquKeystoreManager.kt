package com.example

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Hardware-backed Android Keystore wrapper for the local AES-GCM vault master key.
 * Zero hardcoded keys; zero plaintext master key persistence on disk.
 */
class BqquKeystoreManager(context: Context) {
  companion object {
    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    private const val WRAP_KEY_ALIAS = "bqqu_smart_vault_wrap_v1"
    private const val PREFS_NAME = "bqqu_smart_secure_vault_prefs"
    private const val KEY_WRAPPED_CT = "wrapped_master_ct"
    private const val KEY_WRAPPED_IV = "wrapped_master_iv"
    private const val KEY_EPOCH = "vault_key_epoch"
    private const val GCM_TAG_BITS = 128
  }

  private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
  private val rng = SecureRandom()

  data class VaultKeyMaterial(val masterKey: String, val epoch: Int)

  @Synchronized
  fun getOrCreateVaultMasterKey(): VaultKeyMaterial {
    val ctB64 = prefs.getString(KEY_WRAPPED_CT, null)
    val ivB64 = prefs.getString(KEY_WRAPPED_IV, null)
    val epoch = prefs.getInt(KEY_EPOCH, 1)
    if (!ctB64.isNullOrBlank() && !ivB64.isNullOrBlank()) {
      try {
        val secretKey = getOrCreateWrapKey()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        val iv = Base64.decode(ivB64, Base64.NO_WRAP)
        val ct = Base64.decode(ctB64, Base64.NO_WRAP)
        cipher.init(Cipher.DECRYPT_MODE, secretKey, GCMParameterSpec(GCM_TAG_BITS, iv))
        val plain = String(cipher.doFinal(ct), Charsets.UTF_8)
        if (plain.length >= 32) {
          return VaultKeyMaterial(plain, epoch)
        }
      } catch (_: Exception) {
        // Keystore alias invalidated or rotated; generate fresh key below if unrecoverable.
      }
    }
    val raw = ByteArray(32)
    rng.nextBytes(raw)
    val generated = Base64.encodeToString(raw, Base64.NO_WRAP)
    storeWrappedKey(generated, 1)
    return VaultKeyMaterial(generated, 1)
  }

  @Synchronized
  fun rotateMasterKey(newMasterKey: String, requestedEpoch: Int?): VaultKeyMaterial {
    require(newMasterKey.length >= 16) { "Vault master key must be at least 16 characters." }
    val currentEpoch = prefs.getInt(KEY_EPOCH, 1)
    val nextEpoch = if (requestedEpoch != null && requestedEpoch > currentEpoch) {
      requestedEpoch
    } else {
      currentEpoch + 1
    }
    storeWrappedKey(newMasterKey, nextEpoch)
    return VaultKeyMaterial(newMasterKey, nextEpoch)
  }

  private fun storeWrappedKey(masterKey: String, epoch: Int) {
    val secretKey = getOrCreateWrapKey()
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, secretKey)
    val ct = cipher.doFinal(masterKey.toByteArray(Charsets.UTF_8))
    val iv = cipher.iv
    prefs.edit()
      .putString(KEY_WRAPPED_CT, Base64.encodeToString(ct, Base64.NO_WRAP))
      .putString(KEY_WRAPPED_IV, Base64.encodeToString(iv, Base64.NO_WRAP))
      .putInt(KEY_EPOCH, epoch)
      .commit()
  }

  private fun getOrCreateWrapKey(): SecretKey {
    val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
    val existing = ks.getEntry(WRAP_KEY_ALIAS, null) as? KeyStore.SecretKeyEntry
    if (existing != null) return existing.secretKey

    val keyGen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
    val spec = KeyGenParameterSpec.Builder(
      WRAP_KEY_ALIAS,
      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
    )
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .setRandomizedEncryptionRequired(true)
      .build()
    keyGen.init(spec)
    return keyGen.generateKey()
  }
}
