package com.hiharness.computeruse

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Binder
import android.os.Bundle
import android.util.Log
import java.io.IOException
import java.util.UUID
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

class DisplayHandoff : ContentProvider() {
  private class Pending(val usb: Boolean) {
    val challenge = UUID.randomUUID().toString()
    val result = CompletableDeferred<IDisplaySession?>()
  }

  companion object {
    private val pending = AtomicReference<Pending?>()
    private val owner = Binder()

    internal suspend fun awaitUsb(): IDisplaySession = activate(usb = true) {}

    internal fun cancelUsb() {
      pending.get()?.takeIf { it.usb }?.result?.complete(null)
    }

    private suspend fun activate(usb: Boolean, launch: suspend (String) -> Unit): IDisplaySession {
      val startup = Pending(usb)
      check(pending.compareAndSet(null, startup))
      try {
        launch(startup.challenge)
        return withTimeoutOrNull(if (usb) 120_000L else 5_000L) { startup.result.await() }
          ?: throw IOException("Display activation ended")
      } finally {
        pending.compareAndSet(startup, null)
      }
    }

    internal suspend fun start(context: Context): IDisplaySession = withContext(Dispatchers.IO) {
      val port = withTimeoutOrNull(4000) { localAdbPort(context, pairing = false) }
        ?: throw IOException("Wireless debugging unavailable")
      val adb = LocalAdb()
      try {
        activate(usb = false) { challenge ->
          val apk = context.applicationInfo.sourceDir
          // Start in a separate session. The activation shell waits only for the Binder handoff.
          val command = "exec:read challenge || exit 1; " +
            "printf '%s\\n' \"\$challenge\" | CLASSPATH='$apk' nohup setsid app_process /system/bin " +
            "--nice-name=hi-cua-display ${DisplayProcess::class.java.name} " +
            "${context.packageName} ${context.applicationInfo.uid} >/dev/null 2>&1 & wait"
          runInterruptible {
            check(adb.connect("127.0.0.1", port))
            val stream = adb.openStream(command)
            stream.openOutputStream().apply {
              write((challenge + "\n").toByteArray())
              flush()
            }
          }
        }
      } finally {
        adb.disconnect()
        Log.i("HiDisplay", "Activation transport closed")
      }
    }
  }

  override fun call(method: String, arg: String?, extras: Bundle?): Bundle? {
    if (Binder.getCallingUid() != 2000) return null
    val request = pending.get() ?: return null
    if (method == "usb" && request.usb) return Bundle().apply { putString("challenge", request.challenge) }
    if (method != "attach" || arg != request.challenge) return null
    val binder = extras?.getBinder("session") ?: return null
    if (!request.result.complete(IDisplaySession.Stub.asInterface(binder))) return null
    return Bundle().apply { putBinder("owner", owner) }
  }

  override fun onCreate() = true
  override fun query(uri: Uri, projection: Array<out String>?, selection: String?,
    selectionArgs: Array<out String>?, sortOrder: String?) = null
  override fun insert(uri: Uri, values: ContentValues?) = null
  override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?) = 0
  override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?) = 0
  override fun getType(uri: Uri) = null
}
