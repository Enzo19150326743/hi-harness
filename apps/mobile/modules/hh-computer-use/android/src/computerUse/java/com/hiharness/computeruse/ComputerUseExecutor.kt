package com.hiharness.computeruse

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.accessibilityservice.GestureDescription.StrokeDescription
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Path
import android.graphics.Point
import android.graphics.Rect
import android.graphics.Region
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.util.Base64
import android.view.Display
import android.view.KeyEvent
import android.view.ViewConfiguration
import android.view.WindowInsets
import android.view.WindowManager
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import io.droidmcp.accessibility.QueryScreenTool
import io.droidmcp.core.DroidMcp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

private class ActionFailure(val code: String) : Exception(code)
private fun fail(code: String): Nothing = throw ActionFailure(code)
internal fun ok() = JSONObject().put("ok", true)

private fun JSONObject.string(key: String, limit: Int): String =
  (get(key) as String).also { require(it.isNotBlank() && it.length <= limit) }

internal fun coordinate(value: Any, size: Int): Int {
  val number = (value as Number).toDouble()
  require(number.isFinite() && number >= 0 && number < size)
  return number.toInt()
}

internal fun gestureDuration(value: Any, minimum: Long): Long {
  val ms = (value as Number).toDouble()
  require(ms in minimum.toDouble()..2000.0 && ms % 1 == 0.0)
  return ms.toLong()
}

// The plugin already waits once at the end of a batch. Only extend that wait for recent UI changes.
internal fun remainingSettleMs(now: Long, input: Long, change: Long): Long =
  (minOf(input + 1200, change + 200) - now).coerceAtLeast(0)

// Only retry the focus read. A launch or an input may already have taken effect.
internal suspend fun <T : Any> awaitFocus(timeoutMs: Long, read: () -> T?): T? =
  withTimeoutOrNull(timeoutMs) {
    var target = read()
    while (target == null) {
      delay(75)
      target = read()
    }
    target
  }

internal fun navigationAction(key: String): Int? = when (key.lowercase()) {
  "back" -> AccessibilityService.GLOBAL_ACTION_BACK
  "home" -> AccessibilityService.GLOBAL_ACTION_HOME
  "recents" -> AccessibilityService.GLOBAL_ACTION_RECENTS
  else -> null
}

internal fun validAction(type: String, keys: Set<String>): Boolean {
  if ((type == "windows" || type == "observe") && keys == setOf("type")) return true
  if (type == "key" && keys == setOf("type", "key")) return true
  val app = setOf("type", "appId")
  val window = app + "windowId"
  val required = when (type) {
    "apps", "status", "release" -> setOf("type")
    "open", "windows" -> app
    "observe" -> window
    "click", "double_click", "long_press" -> window + setOf("x", "y")
    "swipe", "drag" -> window + setOf("fromX", "fromY", "toX", "toY")
    "type" -> window + "text"
    "key" -> window + "key"
    else -> return false
  }
  val timed = type == "long_press" || type == "drag" || type == "swipe"
  return keys == required || timed && keys == required + "durationMs"
}

private data class Target(
  val appId: String,
  val id: Int,
  val bounds: Rect,
  val display: Rect? = null,
  val screen: Boolean = false,
) {
  fun describe(result: JSONObject = JSONObject()) = result
    .put("appId", appId).put("windowId", id)
    .put("width", bounds.width()).put("height", bounds.height())
}

internal class ComputerUseExecutor(
  private val service: ComputerUseService,
  private val background: BackgroundDisplay? = null,
) {
  private val displayId = background?.displayId ?: Display.DEFAULT_DISPLAY
  private val sdk by lazy { DroidMcp.builder().addTool(QueryScreenTool(service)).build() }
  private var observed: Target? = null
  private var lastInput = 0L

  private fun windows(): List<AccessibilityWindowInfo> {
    if (background == null) return service.windows
    if (!background.connected || displayId != background.displayId) fail("Background display unavailable")
    return service.windowsOnAllDisplays[displayId].orEmpty()
  }

  suspend fun listApps(active: String? = null): JSONObject = withContext(Dispatchers.IO) {
    val manager = service.packageManager
    val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
    val apps = manager.queryIntentActivities(launcher, 0).associate {
      val id = it.activityInfo.packageName
      id to it.loadLabel(manager).toString().lineSequence().first().trim().take(256).ifBlank { id }
    }
    val entries = JSONArray()
    apps.entries.sortedByDescending { it.key == active }.take(512).forEach { (id, name) ->
      entries.put(JSONObject().put("appId", id).put("name", name).put("foreground", id == active))
    }
    ok().put("apps", entries)
  }

  suspend fun execute(type: String, action: JSONObject): JSONObject = try {
    run(type, action)
  } catch (e: CancellationException) {
    throw e
  } catch (e: ActionFailure) {
    observed = null
    JSONObject().put("ok", false).put("error", e.code)
  } catch (e: Exception) {
    observed = null
    JSONObject().put("ok", false).put("error", "Invalid or unavailable Android action")
  }

  private suspend fun run(type: String, action: JSONObject): JSONObject {
    verifyActive()
    if (type in setOf("apps", "open", "windows", "observe")) observed = null
    if (type == "apps") return listApps(frontWindow(windows())?.root?.packageName?.toString())
    val id = if (action.has("appId")) action.string("appId", 255) else null
    if (type == "open") return open(requireNotNull(id))
    if (type == "key" && id == null) {
      observed = null
      val key = navigationAction(action.string("key", 16)) ?: fail("Unsupported system key")
      if (key == AccessibilityService.GLOBAL_ACTION_BACK) rejectHost(windows())
      if (background != null) {
        if (key != AccessibilityService.GLOBAL_ACTION_BACK) fail("Only Back is available on the background display")
        if (!background.key(KeyEvent.KEYCODE_BACK)) fail("System key rejected")
      } else if (!service.performGlobalAction(key)) fail("System key rejected")
      lastInput = SystemClock.uptimeMillis()
      return ok()
    }
    if (id == service.packageName) fail("App unavailable")
    if (type == "windows") {
      val target = foreground(id)?.first
      val entries = JSONArray()
      if (target != null) entries.put(target.describe())
      return ok().put("windows", entries)
    }
    if (type == "observe") return observe(id)
    requireNotNull(id)
    // Older targeted clients keep the requested windowId across same-app dialogs.
    val frame = observed?.takeIf { it.appId == id && (!it.screen || it.id == action.get("windowId")) }
      ?: fail("Observe this app again")
    when (type) {
      "click", "double_click", "long_press", "swipe", "drag" -> gesture(type, action, frame)
      "type", "key" -> {
        val node = inputField(frame)
        val done = if (type == "type") {
          val text = action.get("text") as String
          require(text.length in 1..1000 && text.none { it.isISOControl() })
          node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
          })
        } else {
          if (action.string("key", 32).lowercase() !in setOf("enter", "return"))
            fail("Android only supports Enter in a focused field")
          node.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id) ||
            background?.key(KeyEvent.KEYCODE_ENTER) == true
        }
        if (!done) fail("Focused field rejected input")
      }
      else -> fail("Unsupported Android action")
    }
    lastInput = SystemClock.uptimeMillis()
    return ok()
  }

  private suspend fun open(id: String): JSONObject {
    if (background != null && id == service.packageName) fail("App unavailable")
    // Returning to the host only confirms focus. It never creates an input target.
    fun focused(): Boolean {
      if (!service.unlocked()) fail("locked")
      return frontWindow(windows())?.root?.packageName?.toString() == id
    }
    if (focused()) return ok()
    val launch = service.packageManager.getLaunchIntentForPackage(id) ?: fail("App unavailable")
    val component = launch.component ?: fail("Invalid app target")
    if (component.packageName != id) fail("Invalid app target")
    try {
      if (background != null) {
        // Android may move an existing foreground task across displays when launching it.
        val inUse = service.windows.any {
          it.displayId == Display.DEFAULT_DISPLAY && it.type == AccessibilityWindowInfo.TYPE_APPLICATION &&
            it.root?.packageName?.toString() == id
        }
        if (inUse) fail("App in use on the main display")
        if (!background.launch(component)) return openFailure("App launch denied")
      } else {
        service.startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      }
    } catch (_: ActivityNotFoundException) {
      return openFailure("App unavailable")
    } catch (_: SecurityException) {
      return openFailure("App launch denied")
    }
    if (awaitFocus(4000) { if (focused()) Unit else null } != null) {
      if (background != null) lastInput = SystemClock.uptimeMillis()
      return ok()
    }
    return openFailure("App did not receive focus")
  }

  private fun openFailure(reason: String): JSONObject {
    val layers = windows()
    val active = frontWindow(layers)?.root?.packageName?.toString()
    val entries = JSONArray()
    for (window in layers) {
      if (!window.isSurface()) continue
      val owner = window.root?.packageName?.toString() ?: continue
      val bounds = Rect().apply { window.getBoundsInScreen(this) }
      if (!bounds.isEmpty) entries.put(Target(owner, window.id, bounds).describe())
      if (entries.length() == 8) break
    }
    return JSONObject().put("ok", false).put("error", reason)
      .put("foregroundAppId", active ?: JSONObject.NULL).put("windows", entries)
  }

  private suspend fun observe(id: String?): JSONObject {
    // A screen can change apps during capture. Reread the virtual screen once, never replay input.
    repeat(if (background != null && id == null) 2 else 1) {
      while (lastInput != 0L) {
        val changed = maxOf(service.lastUiChange(displayId), background?.lastFrame ?: 0L)
        val wait = remainingSettleMs(SystemClock.uptimeMillis(), lastInput, changed)
        if (wait == 0L) break
        delay(wait)
      }
      val (target, root) = awaitFocus(1500) { foreground(id) } ?: fail("Window not focused")
      val tree = tree(target, root)
      if (foreground(id)?.first != target) return@repeat
      val image = screenshot(target)
      if (foreground(id)?.first != target) return@repeat
      lastInput = 0L
      observed = target
      return target.describe(ok()).put("tree", tree).put("image", image)
    }
    fail("Foreground app changed")
  }

  private suspend fun inputField(frame: Target): AccessibilityNodeInfo {
    val id = frame.appId
    // Focus can settle after a click while the keyboard opens.
    repeat(9) { attempt ->
      if (attempt > 0) delay(50)
      verifyActive()
      val window = frontWindow(windows()) ?: return@repeat
      val root = window.root ?: return@repeat
      if (root.packageName?.toString() != id) fail("Foreground app changed")
      if (window.id != frame.id) fail("observe_again")
      val node = if (background != null) {
        // A secondary display can have local focus without owning the system-wide input focus.
        root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.takeIf { it.windowId == root.windowId }
          ?: withContext(Dispatchers.Default) { windowNodes(root).firstOrNull { it.isFocused } }
      } else {
        service.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
          ?.takeIf { it.packageName?.toString() == id && it.windowId == root.windowId }
          ?: root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
      } ?: return@repeat
      if (node.packageName?.toString() != id || node.windowId != frame.id) return@repeat
      if (background != null && frontWindow(windows())?.id != frame.id) fail("observe_again")
      if (node.isEditable || node.actionList.any {
          it.id == AccessibilityNodeInfo.ACTION_SET_TEXT ||
            it.id == AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id
        }) return node
    }
    fail("Focus a text field first")
  }

  private suspend fun gesture(type: String, action: JSONObject, frame: Target) {
    // All coordinates in a batch refer to the screenshot that started it.
    val bounds = frame.bounds
    fun point(x: String, y: String) = Point(
      bounds.left + coordinate(action.get(x), bounds.width()),
      bounds.top + coordinate(action.get(y), bounds.height()),
    )
    val moving = type == "swipe" || type == "drag"
    val from = if (moving) point("fromX", "fromY") else point("x", "y")
    val to = if (moving) point("toX", "toY") else from
    if (moving && from == to) fail("Gesture needs two distinct points")
    fun strokePath(end: Point) = Path().apply {
      moveTo(from.x.toFloat(), from.y.toFloat())
      lineTo(end.x.toFloat(), end.y.toFloat())
    }
    val duration = when (type) {
      "long_press" -> gestureDuration(action.opt("durationMs") ?: 800, 500)
      "swipe" -> gestureDuration(action.opt("durationMs") ?: 300, 100)
      "drag" -> gestureDuration(action.opt("durationMs") ?: 600, 100)
      else -> 50L
    }
    val holdMs = if (type == "drag") ViewConfiguration.getLongPressTimeout() + 100L else 0L
    repeat(if (type == "double_click") 2 else 1) { index ->
      if (index > 0) delay(60)
      verifyPress(frame, from)
      if (background != null) {
        if (moving) background.gesture(from, to, holdMs, duration)
        else background.gesture(from, to, duration, 0)
      } else if (type == "drag") {
        val hold = StrokeDescription(strokePath(from), 0, 1, true)
        val move = hold.continueStroke(strokePath(to), 0, duration, false)
        dispatch(hold)
        var submitted = false
        try {
          // A stationary continued stroke can report completion as soon as the finger goes down.
          delay(holdMs)
          verifyPress(frame, from)
          dispatch(move) { submitted = true }
        } finally {
          if (!submitted) lift(hold)
        }
      } else dispatch(StrokeDescription(strokePath(to), 0, duration))
    }
  }

  // A continued stroke keeps its pointer down even after the completion callback.
  private fun lift(hold: StrokeDescription) {
    val end = hold.continueStroke(hold.path, 0, 1, false)
    service.dispatchGesture(GestureDescription.Builder().addStroke(end).build(), null, null)
  }

  private suspend fun dispatch(
    stroke: StrokeDescription,
    onSubmitted: () -> Unit = {},
  ) = suspendCancellableCoroutine<Unit> { cont ->
    val gesture = GestureDescription.Builder().addStroke(stroke).build()
    val callback = object : AccessibilityService.GestureResultCallback() {
      override fun onCompleted(gesture: GestureDescription) {
        cont.resume(Unit) { _, _, _ -> if (stroke.willContinue()) lift(stroke) }
      }
      override fun onCancelled(gesture: GestureDescription) {
        cont.resumeWithException(ActionFailure("Gesture cancelled"))
      }
    }
    if (service.dispatchGesture(gesture, callback, null)) onSubmitted()
    else cont.resumeWithException(ActionFailure("Gesture rejected"))
  }

  private fun AccessibilityWindowInfo.isSurface() =
    displayId == this@ComputerUseExecutor.displayId &&
      (type == AccessibilityWindowInfo.TYPE_APPLICATION || type == AccessibilityWindowInfo.TYPE_SYSTEM)

  private fun frontWindow(layers: List<AccessibilityWindowInfo>): AccessibilityWindowInfo? {
    val surfaces = layers.filter { it.isSurface() }
    // Keyboards and accessibility overlays may be active while an app owns input focus.
    val owner = surfaces.firstOrNull { it.isFocused && it.type == AccessibilityWindowInfo.TYPE_APPLICATION }
      ?: surfaces.firstOrNull { it.isFocused }
      ?: surfaces.firstOrNull { it.isActive }
    if (owner != null) return owner
    if (background != null) return surfaces.firstOrNull { it.type == AccessibilityWindowInfo.TYPE_APPLICATION }
    val field = service.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return null
    return surfaces.firstOrNull { it.id == field.windowId }
  }

  private fun rejectHost(layers: List<AccessibilityWindowInfo>, checked: AccessibilityWindowInfo? = null) {
    if (layers.any { it !== checked && it.displayId == displayId && it.root?.packageName?.toString() == service.packageName })
      fail("App unavailable")
  }

  private suspend fun verifyPress(frame: Target, point: Point) {
    verifyActive()
    val layers = windows()
    val id = frame.appId
    val target = foreground(if (frame.screen) null else id, layers)?.first
    if (target == null || target.appId != id || frame.screen && target.bounds != frame.bounds)
      fail("Foreground app changed")
    if (target.id != frame.id) fail("observe_again")
    if (!target.bounds.contains(point.x, point.y)) fail("Point outside the app window")
    // Android routes a stroke at touch-down. A display frame can include another app below a dialog.
    for (layer in layers) {
      if (!layer.isSurface()) continue
      val region = Region().apply { layer.getRegionInScreen(this) }
      if (layer.id == target.id) {
        if (frame.screen && !region.contains(point.x, point.y)) fail("Point outside the app window")
        break
      }
      if (region.contains(point.x, point.y) && layer.root?.packageName?.toString() != id)
        fail("Touch targets another app")
    }
  }

  private fun foreground(
    id: String?,
    layers: List<AccessibilityWindowInfo> = windows(),
  ): Pair<Target, AccessibilityNodeInfo>? {
    if (!service.unlocked()) fail("locked")
    val window = frontWindow(layers) ?: return null
    val root = window.root ?: return null
    val owner = root.packageName?.toString() ?: return null
    if (owner == service.packageName) fail("App unavailable")
    if (id != null && owner != id) return null
    val bounds = Rect().apply { window.getBoundsInScreen(this) }
    if (bounds.isEmpty) return null
    if (background != null) {
      rejectHost(layers, window)
      val display = Rect(0, 0, background.width, background.height)
      if (!bounds.intersect(display)) return null
      return Target(owner, window.id, if (id == null) display else bounds, display, screen = id == null) to root
    }
    if (id == null) {
      // A display capture can also see the host behind a dialog or in split screen.
      rejectHost(layers, window)
      val display = service.getSystemService(WindowManager::class.java).maximumWindowMetrics.bounds
      return Target(owner, window.id, display, display, screen = true) to root
    }
    if (Build.VERSION.SDK_INT >= 34) return Target(id, window.id, bounds) to root

    // Older Android versions capture the display. Crop to this app or its dialog.
    rejectHost(layers, window)
    val metrics = service.getSystemService(WindowManager::class.java).maximumWindowMetrics
    val display = metrics.bounds
    val content = Rect(display).apply {
      inset(metrics.windowInsets.getInsetsIgnoringVisibility(
        WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout()))
    }
    for (layer in layers) {
      if (layer.type != AccessibilityWindowInfo.TYPE_INPUT_METHOD || layer.layer <= window.layer) continue
      val keyboard = Rect().apply { layer.getBoundsInScreen(this) }
      if (keyboard.bottom >= content.bottom && keyboard.width() >= content.width() / 2 &&
        keyboard.top > content.top && keyboard.top < content.bottom) {
        content.bottom = keyboard.top
      }
    }
    if (!content.intersect(bounds)) return null
    return Target(id, window.id, content, display) to root
  }

  private suspend fun verifyActive() {
    currentCoroutineContext().ensureActive()
    if (!service.unlocked()) fail("locked")
  }

  // query_screen and Android's global input focus can both refer to the user's main screen.
  private fun windowNodes(root: AccessibilityNodeInfo) = sequence {
    val pending = ArrayDeque<AccessibilityNodeInfo>()
    pending.add(root)
    var remaining = 512
    while (pending.isNotEmpty()) {
      val node = pending.removeFirst()
      yield(node)
      for (index in 0 until minOf(node.childCount, remaining)) {
        remaining--
        node.getChild(index)?.let { pending.add(it) }
      }
    }
  }

  private suspend fun tree(target: Target, windowRoot: AccessibilityNodeInfo): String {
    val id = target.appId
    val bounds = target.bounds
    val out = StringBuilder("Android image pixels [left,top,right,bottom]. Type replaces the focused field. Enter submits.\n")
    fun appendNode(area: Rect, name: String, flags: String, labels: String) {
      if (labels.isBlank() && flags.isBlank()) return
      area.offset(-bounds.left, -bounds.top)
      out.append("[${area.left},${area.top},${area.right},${area.bottom}] ")
        .append(name.substringAfterLast('.')).append(' ')
        .append(flags).append(' ').append(JSONObject.quote(labels)).append('\n')
    }
    if (background != null) {
      return withContext(Dispatchers.Default) {
        var count = 0
        for (node in windowNodes(windowRoot)) {
          currentCoroutineContext().ensureActive()
          count++
          if (!node.isVisibleToUser || node.packageName?.toString() != id) continue
          val area = Rect().apply { node.getBoundsInScreen(this) }
          if (!area.intersect(bounds)) continue
          val flags = buildList {
            if (node.isClickable) add("clickable")
            if (node.isEditable) add("editable")
            if (node.isFocused) add("focused")
            if (node.isSelected) add("selected")
            if (node.isScrollable) add("scrollable")
          }.joinToString(" ")
          val labels = if (node.isPassword) "[password]" else
            listOfNotNull(node.text?.toString(), node.contentDescription?.toString())
              .distinct().joinToString(" ").take(512)
          appendNode(area, node.className.toString(), flags, labels)
          if (out.length > 31900) break
        }
        out.take(31900).toString() + if (out.length > 31900 || count > 512) "\n[truncated]" else ""
      }
    }
    val result = withContext(Dispatchers.Default) { sdk.callTool("query_screen", emptyMap()) }
    // The system may expose the keyboard or a floating control as the active accessibility root.
    if (!result.isSuccess) return out.append("Tree unavailable").toString()
    val root = JSONObject(requireNotNull(result.data))
    if (root.getString("package_name") != id) return out.append("App tree unavailable").toString()
    val nodes = root.getJSONArray("nodes")
    for (i in 0 until nodes.length()) {
      val node = nodes.getJSONObject(i)
      if (node.optString("package") != id) continue
      val box = node.getJSONObject("bounds")
      val area = Rect(box.getInt("left"), box.getInt("top"), box.getInt("right"), box.getInt("bottom"))
      if (!area.intersect(bounds)) continue
      val labels = if (node.optBoolean("is_password")) "[password]" else
        listOfNotNull(node.opt("text") as? String, node.opt("content_description") as? String)
          .distinct().joinToString(" ").take(512)
      val flags = listOf("clickable", "editable", "focused", "selected", "scrollable")
        .filter { node.optBoolean(it) }.joinToString(" ")
      appendNode(area, node.optString("class"), flags, labels)
      if (out.length > 31900) break
    }
    return out.take(31900).toString() +
      if (out.length > 31900 || root.optBoolean("truncated")) "\n[truncated]" else ""
  }

  private suspend fun screenshot(target: Target): JSONObject {
    if (background != null) {
      val bytes = background.capture(target.bounds)
      return withContext(Dispatchers.Default) { jpeg(bytes) }
    }
    val bitmap = suspendCancellableCoroutine<Bitmap> { cont ->
      val callback = object : AccessibilityService.TakeScreenshotCallback {
        override fun onSuccess(result: AccessibilityService.ScreenshotResult) {
          result.hardwareBuffer.use { buffer ->
            if (!cont.isActive) return
            val image = Bitmap.wrapHardwareBuffer(buffer, result.colorSpace)
            if (image == null) cont.resumeWithException(ActionFailure("Window capture failed"))
            else cont.resume(image) { _, abandoned, _ -> abandoned.recycle() }
          }
        }
        override fun onFailure(errorCode: Int) {
          if (cont.isActive) cont.resumeWithException(ActionFailure("Window capture failed ($errorCode)"))
        }
      }
      if (Build.VERSION.SDK_INT >= 34 && !target.screen)
        service.takeScreenshotOfWindow(target.id, service.mainExecutor, callback)
      else service.takeScreenshot(Display.DEFAULT_DISPLAY, service.mainExecutor, callback)
    }
    try {
      return withContext(Dispatchers.Default) {
        val copy = bitmap.copy(Bitmap.Config.ARGB_8888, false) ?: fail("Cannot read window")
        try {
          val area = target.bounds
          val image = if (target.display != null) {
            if (target.display != Rect(0, 0, copy.width, copy.height)) fail("Display changed")
            Bitmap.createBitmap(copy, area.left, area.top, area.width(), area.height())
          } else Bitmap.createScaledBitmap(copy, area.width(), area.height(), true)
          try {
            val output = ByteArrayOutputStream()
            if (!image.compress(Bitmap.CompressFormat.JPEG, 85, output)) fail("Window capture failed")
            jpeg(output.toByteArray())
          } finally {
            if (image !== copy) image.recycle()
          }
        } finally {
          copy.recycle()
        }
      }
    } finally {
      bitmap.recycle()
    }
  }

  private fun jpeg(bytes: ByteArray): JSONObject {
    if (bytes.size > 3 * 1024 * 1024) fail("Window image too large")
    return JSONObject().put("mimeType", "image/jpeg")
      .put("data", Base64.encodeToString(bytes, Base64.NO_WRAP))
  }
}
