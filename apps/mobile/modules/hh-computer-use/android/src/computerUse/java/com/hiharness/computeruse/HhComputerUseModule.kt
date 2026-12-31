package com.hiharness.computeruse

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.RemoteException
import android.util.Log
import android.view.Display
import android.view.KeyEvent
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.json.JSONObject

class HhComputerUseModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
  private val context: Context get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()
  private var process: IDisplaySession? = null
  private var activating: String? = null
  private var screen: BackgroundDisplay? = null
  private var run: String? = null
  private var manual = false
  private var executor: ComputerUseExecutor? = null
  private var sessionDisplay: Int? = null
  private var task: Job? = null
  private val invalidate: () -> Unit = {
    screen?.cancelPreviewTouch()
    task?.cancel()
    task = null
    executor = null
  }

  private fun preview() = mapOf("runId" to run, "manual" to manual)
  private fun notifyPreview() = sendEvent("onPreviewChange", preview())

  private fun finish() {
    invalidate()
    closeScreen()
  }

  private fun closeScreen() {
    executor = null
    screen?.close()
    screen = null
    manual = false
    if (run != null) {
      run = null
      notifyPreview()
    }
  }

  private fun disable() {
    finish()
    try {
      process?.shutdown()
    } catch (_: RemoteException) {
      Log.i("HiDisplay", "Display process exited")
    }
    process = null
  }

  private suspend fun activate(usb: Boolean): Boolean {
    if (process != null) return true
    check(activating == null)
    activating = if (usb) "usb" else "connecting"
    sendEvent("onBackgroundChange")
    try {
      val remote = if (usb) DisplayHandoff.awaitUsb() else DisplayHandoff.start(context)
      remote.asBinder().linkToDeath({
        main.post {
          if (process === remote) {
            disable()
            sendEvent("onBackgroundChange")
          }
        }
      }, 0)
      invalidate()
      process = remote
      context.pairingPrefs().edit().putBoolean("background", true).apply()
      return true
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      Log.i("HiDisplay", "Activation ended: " + e.javaClass.simpleName)
      return false
    } finally {
      activating = null
      sendEvent("onBackgroundChange")
    }
  }

  override fun definition() = ModuleDefinition {
    Name("HhComputerUse")
    Events("onBackgroundChange", "onPreviewChange")
    OnCreate { main.post { ComputerUseService.onInvalidate = invalidate } }
    OnDestroy {
      main.post {
        if (ComputerUseService.onInvalidate === invalidate) ComputerUseService.onInvalidate = null
        DisplayHandoff.cancelUsb()
        disable()
        scope.cancel()
      }
    }

    Function("reset") { main.post { sessionDisplay = null; finish() }; Unit }

    AsyncFunction("backgroundStatus") {
      activating ?: when {
        process != null -> "on"
        context.pairingPrefs().getBoolean("background", false) -> "disconnected"
        else -> "off"
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("disableBackground") {
      disable()
      context.pairingPrefs().edit().putBoolean("background", false).apply()
      sendEvent("onBackgroundChange")
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("wirelessStatus") Coroutine { notifications: Boolean ->
      withContext(Dispatchers.Main.immediate) {
        val status = wirelessStatus(context, notifications)
        if (status == "paired" && !activate(false)) "offline" else status
      }
    }
    AsyncFunction("activateUsb") Coroutine { ->
      withContext(Dispatchers.Main.immediate) { activate(true) }
    }
    Function("cancelUsb") { DisplayHandoff.cancelUsb() }
    AsyncFunction("openWirelessSettings") { notifications: Boolean ->
      openWirelessSettings(appContext.currentActivity ?: throw Exceptions.MissingActivity(), notifications)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("preview") { preview() }.runOnQueue(Queues.MAIN)
    AsyncFunction("takeControl") { id: String, take: Boolean ->
      if (run == id) {
        manual = take
        invalidate()
        notifyPreview()
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("previewBack") Coroutine { id: String ->
      withContext(Dispatchers.Main.immediate) {
        if (run == id && manual && context.unlocked()) screen?.key(KeyEvent.KEYCODE_BACK)
        Unit
      }
    }
    AsyncFunction("endPreview") { id: String ->
      if (run == id) {
        sessionDisplay = null
        finish()
      }
    }.runOnQueue(Queues.MAIN)
    View(ComputerUsePreview::class) {
      Prop("runId") { view: ComputerUsePreview, id: String ->
        view.bind(screen?.takeIf { id == run }) { id == run && manual }
      }
      OnViewDestroys { view -> view.unbind() }
    }
    AsyncFunction("execute") { action: String, promise: Promise ->
      val request = JSONObject(action)
      val type = request.getString("type")
      val id = request.remove("runId") as? String
      require(validAction(type, request.keys().asSequence().toSet()))
      if (type == "release") {
        // Discovery releases its device reservation too. Only the run owner ends a preview.
        if (run == null || id == run) {
          sessionDisplay = null
          finish()
        }
        promise.resolve(ok().toString())
        return@AsyncFunction
      }
      if (task?.isActive == true && type != "status") {
        promise.reject("unavailable", "Android executor busy", null)
        return@AsyncFunction
      }
      if (type == "status") {
        promise.resolve(ok().put("runPreview", true).put("manual", manual)
          .put("accessibility", ComputerUseService.bound != null)
          .put("unlocked", context.unlocked()).toString())
        return@AsyncFunction
      }
      task = scope.launch {
        try {
          val result = withTimeout(12_000) { execute(type, request, id) }
          promise.resolve(result.toString())
        } catch (e: Exception) {
          if (task === coroutineContext[Job]) executor = null
          if (manual) promise.resolve(failed("manual_control").toString())
          else promise.reject("interrupted", "Android action interrupted", e)
        }
      }
    }.runOnQueue(Queues.MAIN)
  }

  private fun failed(reason: String) = JSONObject().put("ok", false).put("error", reason)

  private suspend fun execute(type: String, action: JSONObject, id: String?): JSONObject {
    val service = ComputerUseService.bound ?: return failed("accessibility_required")
    if (!service.unlocked()) return failed("locked")
    if (manual) return failed("manual_control")
    if (run != null && executor == null && type !in setOf("open", "apps", "windows", "observe"))
      return failed("observe_again")
    val remote = process
    if (remote == null && context.pairingPrefs().getBoolean("background", false)) {
      return failed("Background display needs activation")
    }
    val target = screen?.displayId ?: if (remote == null) Display.DEFAULT_DISPLAY else Display.INVALID_DISPLAY
    if (sessionDisplay != null && sessionDisplay != target) return failed("Display changed")
    if (remote != null) {
      if (id != null && run != null && run != id) closeScreen()
      if (screen == null) {
        when (type) {
          "apps" -> return ComputerUseExecutor(service).listApps()
          "windows" -> return ok().put("windows", org.json.JSONArray())
          "open" -> {
            val display = BackgroundDisplay(remote)
            try {
              if (!display.start()) return failed("Virtual display unavailable")
              screen = display
            } finally {
              if (screen !== display) display.close()
            }
          }
          else -> return failed("Open an app on the background display first")
        }
      }
    }
    sessionDisplay = screen?.displayId ?: Display.DEFAULT_DISPLAY
    val current = executor ?: ComputerUseExecutor(service, screen).also { executor = it }
    val opened = screen?.takeIf { run == null }
    try {
      val result = current.execute(type, action)
      if (!service.unlocked()) return failed("locked")
      // A system chooser can own the first window before the requested app receives focus.
      if (opened != null && id != null && (result.optBoolean("ok") || !result.isNull("foregroundAppId"))) {
        run = id
        notifyPreview()
      }
      return result
    } finally {
      if (opened != null && screen === opened && run == null && id != null) {
        sessionDisplay = null
        closeScreen()
      }
    }
  }
}
