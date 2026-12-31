package com.hiharness.computeruse

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Log
import io.github.muntashirakon.adb.AbsAdbConnectionManager
import java.io.IOException
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.cert.Certificate
import java.util.concurrent.TimeUnit
import javax.security.auth.x500.X500Principal
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

private const val KEY = "hi-harness-wireless-client"
private const val LOOPBACK = "127.0.0.1"

internal class LocalAdb : AbsAdbConnectionManager() {
  private val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

  init {
    setApi(Build.VERSION.SDK_INT)
    setTimeout(5, TimeUnit.SECONDS)
    if (!store.containsAlias(KEY)) {
      val spec = KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_SIGN)
        .setKeySize(2048)
        // Conscrypt encodes the TLS signature before calling the Keystore signing operation.
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setCertificateSubject(X500Principal("CN=hi harness"))
        .setDigests(KeyProperties.DIGEST_NONE, KeyProperties.DIGEST_SHA256,
          KeyProperties.DIGEST_SHA384, KeyProperties.DIGEST_SHA512)
        .setSignaturePaddings(KeyProperties.SIGNATURE_PADDING_RSA_PKCS1,
          KeyProperties.SIGNATURE_PADDING_RSA_PSS)
        .build()
      KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_RSA, "AndroidKeyStore").apply {
        initialize(spec)
        generateKeyPair()
      }
    }
  }

  override fun getDeviceName() = "hi-harness"
  override fun getPrivateKey() = store.getKey(KEY, null) as PrivateKey
  override fun getCertificate(): Certificate = store.getCertificate(KEY)
}

internal suspend fun pairLocally(context: Context, code: String) = withContext(Dispatchers.IO) {
  require(code.matches(Regex("[0-9]{6}")))
  val port = withTimeoutOrNull(5000) { localAdbPort(context, pairing = true) }
    ?: throw IOException("Local pairing service not found")
  check(LocalAdb().pair(LOOPBACK, port, code))
  Log.i("HiWireless", "Paired with the local wireless debugging service")
}
