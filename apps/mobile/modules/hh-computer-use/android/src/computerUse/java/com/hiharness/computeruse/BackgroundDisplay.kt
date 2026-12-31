package com.hiharness.computeruse

import android.content.ComponentName
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.graphics.Point
import android.graphics.Rect
import android.media.Image
import android.media.ImageReader
import android.os.Handler
import android.os.Looper
import android.os.RemoteException
import android.os.SystemClock
import android.util.Log
import android.view.Display
import android.view.MotionEvent
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout

internal class BackgroundDisplay(private val helper: IDisplaySession) {
  val width = 720
  val height = 1440
  private val bounds = Rect(0, 0, width, height)
  private val reader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 3)
  private var latest: Image? = null
  private val packed by lazy { ByteBuffer.allocateDirect(width * height * 4) }
  var onFrame: (() -> Unit)? = null
  var lastFrame = 0L
    private set
  var displayId = Display.INVALID_DISPLAY
    private set

  val connected get() = displayId > Display.DEFAULT_DISPLAY && helper.asBinder().isBinderAlive

  suspend fun start(): Boolean {
    reader.setOnImageAvailableListener({ source ->
      synchronized(source) {
        val next = source.acquireLatestImage() ?: return@setOnImageAvailableListener
        latest?.close()
        latest = next
        lastFrame = SystemClock.uptimeMillis()
      }
      onFrame?.invoke()
    }, Handler(Looper.getMainLooper()))
    displayId = withContext(Dispatchers.IO) { helper.create(reader.surface, width, height, 320) }
    return connected
  }

  private fun discardFrame() = synchronized(reader) {
    latest?.close()
    latest = null
  }

  fun close() {
    cancelPreviewTouch()
    displayId = Display.INVALID_DISPLAY
    onFrame = null
    reader.setOnImageAvailableListener(null, null)
    discardFrame()
    reader.close()
    try {
      helper.releaseDisplay()
    } catch (_: RemoteException) {
      Log.i("HiDisplay", "Display process ended before release")
    }
  }

  suspend fun launch(component: ComponentName): Boolean {
    discardFrame()
    return withContext(Dispatchers.IO) { helper.launch(component.packageName, component.className) }
  }

  suspend fun key(code: Int) = withContext(Dispatchers.IO) { helper.key(code) }

  private var previewDown: Long? = null
  private var previewX = 0f
  private var previewY = 0f

  // Binder delivers one-way touches in order. A queued event belongs only to this display.
  fun previewTouch(action: Int, downTime: Long, x: Float, y: Float): Boolean {
    if (action != MotionEvent.ACTION_DOWN && previewDown != downTime) return false
    previewDown = if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) null else downTime
    previewX = x
    previewY = y
    return try {
      helper.previewTouch(displayId, action, downTime, x, y)
      true
    } catch (_: RemoteException) {
      previewDown = null
      false
    }
  }

  fun cancelPreviewTouch() {
    previewDown?.let { previewTouch(MotionEvent.ACTION_CANCEL, it, previewX, previewY) }
  }

  suspend fun gesture(from: Point, to: Point, holdMs: Long, moveMs: Long) = withContext(Dispatchers.IO) {
    val down = SystemClock.uptimeMillis()
    var progress = 0f
    fun touch(action: Int) = helper.touch(action, down,
      from.x + (to.x - from.x) * progress, from.y + (to.y - from.y) * progress)
    check(touch(MotionEvent.ACTION_DOWN))
    var lifted = false
    try {
      delay(holdMs)
      val start = SystemClock.uptimeMillis()
      while (moveMs > 0 && progress < 1f) {
        delay(12)
        progress = ((SystemClock.uptimeMillis() - start).toFloat() / moveMs).coerceAtMost(1f)
        check(touch(MotionEvent.ACTION_MOVE))
      }
      lifted = touch(MotionEvent.ACTION_UP)
      check(lifted)
    } finally {
      if (!lifted && connected) touch(MotionEvent.ACTION_CANCEL)
    }
  }

  fun copyFrame(bitmap: Bitmap): Boolean = copyFrame(bitmap, bounds)

  // Preview and tool captures share the latest frame. Only repack padded rows or a window crop.
  private fun copyFrame(bitmap: Bitmap, area: Rect): Boolean = synchronized(reader) {
    val plane = latest?.planes?.single() ?: return false
    val source = plane.buffer.duplicate()
    if (plane.rowStride == bitmap.rowBytes && area.top == 0) {
      bitmap.copyPixelsFromBuffer(source)
    } else {
      val rows = packed
      rows.clear()
      for (y in area.top until area.bottom) {
        val offset = y * plane.rowStride + area.left * plane.pixelStride
        source.limit(offset + bitmap.rowBytes)
        source.position(offset)
        rows.put(source)
      }
      rows.flip()
      bitmap.copyPixelsFromBuffer(rows)
    }
    true
  }

  suspend fun capture(bounds: Rect): ByteArray = withContext(Dispatchers.Default) {
    val bitmap = Bitmap.createBitmap(bounds.width(), bounds.height(), Bitmap.Config.ARGB_8888)
    try {
      withTimeout(1500) {
        while (!copyFrame(bitmap, bounds)) delay(16)
      }
      val out = ByteArrayOutputStream()
      check(bitmap.compress(Bitmap.CompressFormat.JPEG, 85, out))
      out.toByteArray()
    } finally {
      bitmap.recycle()
    }
  }
}
