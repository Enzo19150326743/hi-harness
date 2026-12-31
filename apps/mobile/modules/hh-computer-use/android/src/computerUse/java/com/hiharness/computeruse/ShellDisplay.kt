package com.hiharness.computeruse

import android.app.ActivityOptions
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.os.Build
import android.os.SystemClock
import android.view.Display
import android.view.InputDevice
import android.view.InputEvent
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.Surface

internal class ShellDisplay(private val context: Context) {
  private var screen: VirtualDisplay? = null
  private val taskApi = Class.forName("android.app.IActivityTaskManager")
  private val tasks = Class.forName("android.app.ActivityTaskManager").getMethod("getService").invoke(null)
  private val independentFocus = Build.VERSION.SDK_INT >= 34 &&
    context.checkSelfPermission("android.permission.ADD_TRUSTED_DISPLAY") == PackageManager.PERMISSION_GRANTED

  fun create(surface: Surface, width: Int, height: Int, dpi: Int): Int {
    release()
    var flags = DisplayManager.VIRTUAL_DISPLAY_FLAG_PUBLIC or
      DisplayManager.VIRTUAL_DISPLAY_FLAG_OWN_CONTENT_ONLY or SUPPORTS_TOUCH or DESTROY_CONTENT_ON_REMOVAL
    if (independentFocus) flags = flags or TRUSTED or OWN_FOCUS or STEAL_TOP_FOCUS_DISABLED
    val created = context.getSystemService(DisplayManager::class.java)
      .createVirtualDisplay("hi harness", width, height, dpi, surface, flags)
      ?: return Display.INVALID_DISPLAY
    try {
      val display = created.display
      if (!display.isValid || display.displayId <= Display.DEFAULT_DISPLAY) return Display.INVALID_DISPLAY
      if (independentFocus) {
        // The editor receives text directly. Keep the user's keyboard on the main display.
        val wm = Class.forName("android.view.WindowManagerGlobal").getMethod("getWindowManagerService").invoke(null)
        Class.forName("android.view.IWindowManager").getMethod("setDisplayImePolicy", Integer.TYPE, Integer.TYPE)
          .invoke(wm, display.displayId, IME_POLICY_HIDE)
      }
      screen = created
      return display.displayId
    } finally {
      if (screen == null) created.release()
    }
  }

  fun release() {
    screen?.release()
    screen = null
  }

  fun launch(packageName: String, className: String): Boolean {
    val display = screen?.display?.takeIf { it.isValid } ?: return false
    val launch = context.packageManager.getLaunchIntentForPackage(packageName) ?: return false
    if (launch.component?.className != className || launch.component?.packageName != packageName) return false
    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_MULTIPLE_TASK)
    val options = ActivityOptions.makeBasic().setLaunchDisplayId(display.displayId)
    // Shell can launch on an untrusted secondary display. app_process has no registered application thread.
    val start = taskApi.methods.single { it.name == "startActivity" }
    val result = start.invoke(tasks, null, context.packageName, null, launch, null,
      null, null, -1, 0, null, options.toBundle()) as Int
    return result >= 0
  }

  fun key(code: Int): Boolean {
    if (code != KeyEvent.KEYCODE_BACK && code != KeyEvent.KEYCODE_ENTER) return false
    val start = SystemClock.uptimeMillis()
    fun send(action: Int) = inject(KeyEvent(start, SystemClock.uptimeMillis(), action, code,
      0, 0, KeyCharacterMap.VIRTUAL_KEYBOARD, 0, 0, InputDevice.SOURCE_KEYBOARD))
    // On single-focus Android, system keys raise their target display. Restore the task
    // that was focused immediately before this key only if our display took its place.
    val previous = if (independentFocus) null else focusedTask()
    try {
      return send(KeyEvent.ACTION_DOWN) && send(KeyEvent.ACTION_UP)
    } finally {
      if (previous?.first == Display.DEFAULT_DISPLAY && focusedTask()?.first == screen?.display?.displayId) {
        taskApi.getMethod("setFocusedTask", Integer.TYPE).invoke(tasks, previous.second)
      }
    }
  }

  private fun focusedTask(): Pair<Int, Int>? {
    val info = taskApi.getMethod("getFocusedRootTaskInfo").invoke(tasks) ?: return null
    return info.javaClass.getField("displayId").getInt(info) to info.javaClass.getField("taskId").getInt(info)
  }

  fun touch(action: Int, downTime: Long, x: Float, y: Float, previewDisplay: Int? = null): Boolean {
    if (previewDisplay != null && screen?.display?.displayId != previewDisplay) return false
    require(action in MotionEvent.ACTION_DOWN..MotionEvent.ACTION_CANCEL)
    // Tapping another display should leave the user's keyboard on the main display.
    val finger = MotionEvent.PointerProperties().apply { id = 0; toolType = MotionEvent.TOOL_TYPE_FINGER }
    val point = MotionEvent.PointerCoords().apply {
      this.x = x
      this.y = y
      pressure = 1f
      size = 1f
    }
    val event = MotionEvent.obtain(downTime, SystemClock.uptimeMillis(), action, 1,
      arrayOf(finger), arrayOf(point), 0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, NO_FOCUS_CHANGE)
    try {
      return inject(event, if (previewDisplay == null) WAIT_FOR_FINISHED else ASYNC)
    } finally {
      event.recycle()
    }
  }

  private fun inject(event: InputEvent, mode: Int = WAIT_FOR_FINISHED): Boolean {
    val display = screen?.display?.takeIf { it.isValid } ?: return false
    Input.setDisplay.invoke(event, display.displayId)
    return Input.inject.invoke(Input.instance, event, mode) == true
  }

  private object Input {
    private val manager = Class.forName(if (Build.VERSION.SDK_INT >= 34)
      "android.hardware.input.InputManagerGlobal" else "android.hardware.input.InputManager")
    val instance = manager.getMethod("getInstance").invoke(null)
    val inject = manager.getMethod("injectInputEvent", InputEvent::class.java, Integer.TYPE)
    val setDisplay = InputEvent::class.java.getMethod("setDisplayId", Integer.TYPE)
  }

  private companion object {
    const val NO_FOCUS_CHANGE = 0x40
    const val SUPPORTS_TOUCH = 1 shl 6
    const val DESTROY_CONTENT_ON_REMOVAL = 1 shl 8
    const val TRUSTED = 1 shl 10
    const val OWN_FOCUS = 1 shl 14
    const val STEAL_TOP_FOCUS_DISABLED = 1 shl 16
    const val IME_POLICY_HIDE = 2
    const val ASYNC = 0
    const val WAIT_FOR_FINISHED = 2
  }
}
