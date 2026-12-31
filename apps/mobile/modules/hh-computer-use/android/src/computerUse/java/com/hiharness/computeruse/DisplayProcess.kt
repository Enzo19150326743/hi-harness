package com.hiharness.computeruse

import android.content.AttributionSource
import android.content.Context
import android.content.pm.ProviderInfo
import android.os.Binder
import android.os.Bundle
import android.os.IBinder
import android.os.Looper
import android.os.Parcel
import android.os.Process
import android.util.Log
import android.view.Surface
import kotlin.system.exitProcess

internal object DisplayProcess {
  private lateinit var owner: IBinder

  @JvmStatic fun main(args: Array<String>) {
    check(Process.myUid() == 2000)
    val challenge = if (args.getOrNull(2) == "usb") null else {
      System.`in`.bufferedReader().use { it.readLine() } ?: return
    }
    if (Looper.getMainLooper() == null) Looper.prepareMainLooper()
    val thread = Class.forName("android.app.ActivityThread")
    val system = thread.getMethod("getSystemContext").invoke(thread.getMethod("systemMain").invoke(null)) as Context
    val context = system.createPackageContext("com.android.shell", 0)
    val uid = args[1].toInt()
    val session = Session(uid, ShellDisplay(context))
    owner = attach(args[0], uid, challenge, session) ?: exitProcess(1)
    owner.linkToDeath({ exitProcess(0) }, 0)
    Log.i("HiDisplay", "Binder attached")
    Looper.loop()
  }

  // A shell process is not a registered app process. Acquire the provider as an external caller.
  private fun attach(packageName: String, uid: Int, challenge: String?, session: IBinder): IBinder? {
    val manager = Class.forName("android.app.ActivityManager").getMethod("getService").invoke(null)
    val api = Class.forName("android.app.IActivityManager")
    val authority = "$packageName.cua.display"
    val user = Class.forName("android.os.UserHandle").getMethod("getUserId", Integer.TYPE).invoke(null, uid) as Int
    val token = Binder()
    val holder = api.getMethod("getContentProviderExternal", String::class.java, Integer.TYPE,
      IBinder::class.java, String::class.java).invoke(manager, authority, user, token, "hi-cua") ?: return null
    try {
      val info = holder.javaClass.getField("info").get(holder) as ProviderInfo
      check(info.applicationInfo.uid == uid && info.packageName == packageName)
      val provider = holder.javaClass.getField("provider").get(holder)
      val source = AttributionSource.Builder(Process.myUid()).setPackageName("com.android.shell").build()
      val call = Class.forName("android.content.IContentProvider").getMethod("call",
        AttributionSource::class.java, String::class.java, String::class.java, String::class.java, Bundle::class.java)
      // Wireless activation sends the nonce on stdin. USB can request one while the app is waiting.
      val nonce = challenge ?: (call.invoke(provider, source, authority, "usb", null, null) as Bundle?)
        ?.getString("challenge") ?: return null
      val args = Bundle().apply { putBinder("session", session) }
      val reply = call.invoke(provider, source, authority, "attach", nonce, args) as Bundle?
      return reply?.getBinder("owner")
    } finally {
      api.getMethod("removeContentProviderExternalAsUser", String::class.java, IBinder::class.java,
        Integer.TYPE).invoke(manager, authority, token, user)
    }
  }

  private class Session(private val uid: Int, private val screen: ShellDisplay) : IDisplaySession.Stub() {
    @Synchronized
    override fun onTransact(code: Int, data: Parcel, reply: Parcel?, flags: Int): Boolean {
      if (Binder.getCallingUid() != uid) throw SecurityException("Unexpected client")
      val token = Binder.clearCallingIdentity()
      try {
        return super.onTransact(code, data, reply, flags)
      } finally {
        Binder.restoreCallingIdentity(token)
      }
    }

    override fun create(surface: Surface, width: Int, height: Int, dpi: Int): Int =
      try { screen.create(surface, width, height, dpi) } finally { surface.release() }

    override fun releaseDisplay() = screen.release()
    override fun launch(packageName: String, className: String) = screen.launch(packageName, className)

    override fun shutdown() {
      screen.release()
      android.os.Handler(Looper.getMainLooper()).post { exitProcess(0) }
    }
    override fun key(code: Int) = screen.key(code)
    override fun touch(action: Int, downTime: Long, x: Float, y: Float) =
      screen.touch(action, downTime, x, y)
    override fun previewTouch(displayId: Int, action: Int, downTime: Long, x: Float, y: Float) {
      screen.touch(action, downTime, x, y, previewDisplay = displayId)
    }
  }
}
