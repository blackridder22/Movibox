package app.movibox

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import java.security.UnrecoverableKeyException
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Account keys and tokens. Each one is sealed with AES-256-GCM under a key that Android's
 * keystore made and never gives out, and only the sealed form is written to the app's
 * private storage. The entry's name is bound into the seal, so one entry's value cannot be
 * passed off as another's.
 */
internal class KeyVault(context: Context) {
  private val entries = context.getSharedPreferences("movibox.keys", Context.MODE_PRIVATE)

  private fun key(): SecretKey {
    val keystore = KeyStore.getInstance(PROVIDER).apply { load(null) }
    (keystore.getKey(ALIAS, null) as? SecretKey)?.let {
      return it
    }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER)
    generator.init(
      KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build()
    )
    return generator.generateKey()
  }

  fun put(name: String, value: String) {
    val cipher = Cipher.getInstance(SEAL)
    cipher.init(Cipher.ENCRYPT_MODE, key())
    cipher.updateAAD(name.toByteArray())
    val sealed = cipher.iv + cipher.doFinal(value.toByteArray())
    check(entries.edit().putString(name, Base64.encodeToString(sealed, Base64.NO_WRAP)).commit())
  }

  /** The stored value, or null when there is none. Other failures are thrown. */
  fun get(name: String): String? {
    val sealed = entries.getString(name, null) ?: return null
    return try {
      val bytes = Base64.decode(sealed, Base64.NO_WRAP)
      val cipher = Cipher.getInstance(SEAL)
      cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(TAG_BITS, bytes, 0, NONCE))
      cipher.updateAAD(name.toByteArray())
      String(cipher.doFinal(bytes, NONCE, bytes.size - NONCE))
    } catch (lost: Exception) {
      // The keystore key is gone or the entry is damaged: it can never be read again, so it
      // counts as missing and MoviBox asks for the key anew.
      if (lost is AEADBadTagException ||
        lost is KeyPermanentlyInvalidatedException ||
        lost is UnrecoverableKeyException ||
        lost is IllegalArgumentException ||
        lost is IndexOutOfBoundsException
      ) {
        remove(name)
        null
      } else {
        throw lost
      }
    }
  }

  fun remove(name: String): Boolean {
    val existed = entries.contains(name)
    entries.edit().remove(name).commit()
    return existed
  }

  private companion object {
    const val PROVIDER = "AndroidKeyStore"
    const val ALIAS = "app.movibox.keys"
    const val SEAL = "AES/GCM/NoPadding"
    const val NONCE = 12
    const val TAG_BITS = 128
  }
}
