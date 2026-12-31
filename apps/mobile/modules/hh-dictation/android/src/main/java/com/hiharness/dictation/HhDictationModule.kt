package com.hiharness.dictation

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.speech.SpeechRecognizer
import android.view.HapticFeedbackConstants
import expo.modules.interfaces.permissions.PermissionsStatus
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class HhDictationModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private var active: DictationSession? = null
  private val context get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()
  private val settings get() = context.getSharedPreferences("hh.dictation", Context.MODE_PRIVATE)
  private val allowOnline get() = settings.getBoolean("allowOnline", true)

  override fun definition() = ModuleDefinition {
    Name("HhDictation")
    Events("onDictation")

    Function("allowsOnlineRecognition") { allowOnline }
    Function("setOnlineRecognition") { enabled: Boolean ->
      settings.edit().putBoolean("allowOnline", enabled).apply()
    }

    AsyncFunction("prepare") { id: String, locale: String ->
      cancel()
      val local = Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(context)
      val system = allowOnline && SpeechRecognizer.isRecognitionAvailable(context)
      if (!local && !system) {
        sendEvent("onDictation", mapOf("id" to id, "kind" to "error", "reason" to "unsupported", "text" to ""))
        return@AsyncFunction
      }
      val session = DictationSession(id, context, locale) { event ->
        if (active?.id == id) {
          if (event["kind"] == "error" || event["kind"] == "final") active = null
          sendEvent("onDictation", event)
        }
      }
      active = session
      val permission = Manifest.permission.RECORD_AUDIO
      if (context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED) {
        session.prepare(local, system)
      } else {
        val manager = appContext.permissions ?: throw Exceptions.PermissionsModuleNotFound()
        manager.askForPermissions({ response ->
          main.post {
            if (active === session) {
              if (response[permission]?.status == PermissionsStatus.GRANTED) {
                session.prepare(local, system)
              } else session.fail("micDenied")
            }
          }
        }, permission)
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("start") { id: String ->
      val session = active?.takeIf { it.id == id } ?: return@AsyncFunction
      if (appContext.currentActivity?.hasWindowFocus() != true) session.fail("interrupted")
      else session.start(allowOnline)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("enteredCancelTarget") { id: String ->
      val session = active
      if (session?.id == id && session.isListening) {
        appContext.currentActivity?.window?.decorView?.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("finish") { id: String ->
      if (active?.id == id) active?.finish()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("cancel") { id: String ->
      if (active?.id == id) cancel()
    }.runOnQueue(Queues.MAIN)

    OnActivityEntersBackground { active?.interrupt() }
    OnActivityDestroys { cancel() }
    OnDestroy { main.post { cancel() } }
  }

  private fun cancel() {
    active?.cancel()
    active = null
  }
}
