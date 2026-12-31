package com.hiharness.computeruse

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Settings
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

private const val CHANNEL = "wireless-pairing"
private const val NOTICE = 34942
private const val CODE = "pairingCode"

private fun Context.pairingNotice(text: Int, allowReply: Boolean) {
  val manager = getSystemService(NotificationManager::class.java)
  manager.createNotificationChannel(NotificationChannel(
    CHANNEL, getString(R.string.hh_wifi_title), NotificationManager.IMPORTANCE_HIGH))
  val notification = Notification.Builder(this, CHANNEL)
    .setSmallIcon(R.drawable.hh_wireless)
    .setShowWhen(false)
    .setOnlyAlertOnce(true)
    .setContentTitle(getString(R.string.hh_wifi_title))
    .setContentText(getString(text))
    .setVisibility(Notification.VISIBILITY_SECRET)
    .setTimeoutAfter(180_000)
  if (allowReply) {
    val intent = PendingIntent.getBroadcast(this, 0, Intent(this, WirelessPairingReply::class.java),
      PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_CANCEL_CURRENT or PendingIntent.FLAG_ONE_SHOT)
    val field = RemoteInput.Builder(CODE).setLabel(getString(R.string.hh_wifi_code)).build()
    val action = Notification.Action.Builder(null, getString(R.string.hh_wifi_reply), intent)
      .addRemoteInput(field).setAuthenticationRequired(true).build()
    notification.addAction(action)
  } else if (text == R.string.hh_wifi_paired) {
    packageManager.getLaunchIntentForPackage(packageName)?.let { launch ->
      launch.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
      notification.setContentIntent(PendingIntent.getActivity(this, 0, launch, PendingIntent.FLAG_IMMUTABLE))
        .setAutoCancel(true)
    }
  }
  manager.notify(NOTICE, notification.build())
}

class WirelessPairingReply : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val code = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(CODE)?.toString()?.trim() ?: return
    val pending = goAsync()
    pairing = CoroutineScope(Dispatchers.IO).launch {
      try {
        context.pairingNotice(R.string.hh_wifi_pairing, false)
        pairLocally(context, code)
        context.pairingPrefs().edit().putBoolean("paired", true).apply()
        context.pairingNotice(R.string.hh_wifi_paired, false)
      } catch (e: Exception) {
        Log.w("HiWireless", "Pairing failed: " + e.javaClass.simpleName)
        context.pairingNotice(R.string.hh_wifi_failed, true)
      } finally {
        pending.finish()
      }
    }
  }
}

@Volatile private var pairing: Job? = null

internal fun Context.pairingPrefs() = getSharedPreferences(CHANNEL, Context.MODE_PRIVATE)

private fun Context.developerOptionsEnabled() =
  Settings.Global.getInt(contentResolver, Settings.Global.DEVELOPMENT_SETTINGS_ENABLED, 0) == 1

private fun NotificationManager.pairingMuted() =
  getNotificationChannel(CHANNEL)?.importance == NotificationManager.IMPORTANCE_NONE

internal suspend fun wirelessStatus(context: Context, checkNotifications: Boolean): String {
  if (!context.developerOptionsEnabled()) return "developer"
  val manager = context.getSystemService(NotificationManager::class.java)
  if (checkNotifications && (!manager.areNotificationsEnabled() || manager.pairingMuted())) {
    return "notifications"
  }
  pairing?.join()
  manager.cancel(NOTICE)
  if (!context.pairingPrefs().getBoolean("paired", false)) return "ready"
  return "paired"
}

internal fun openWirelessSettings(activity: Activity, notifications: Boolean): Boolean {
  val manager = activity.getSystemService(NotificationManager::class.java)
  val muted = manager.pairingMuted()
  val intent = when {
    !activity.developerOptionsEnabled() -> Intent(Settings.ACTION_DEVICE_INFO_SETTINGS)
    notifications && manager.areNotificationsEnabled() && muted ->
      Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
        .putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName)
        .putExtra(Settings.EXTRA_CHANNEL_ID, CHANNEL)
    notifications -> Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
      .putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName)
    !manager.areNotificationsEnabled() || muted -> return false
    else -> Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS)
  }
  activity.startActivity(intent)
  if (intent.action == Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS) {
    activity.pairingNotice(R.string.hh_wifi_hint, true)
  }
  return true
}
