package com.hiharness.photos

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.view.MotionEvent
import android.view.ViewConfiguration
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.Promise
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min

internal class MarkupView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onMarkupChange by EventDispatcher()
  private val onImageError by EventDispatcher<Unit>()
  private val scope = MainScope()
  private var decoding: Job? = null
  private var imageId: String? = null
  private var photo: Bitmap? = null
  private val photoPaint = Paint(Paint.FILTER_BITMAP_FLAG)
  private val marks = mutableListOf<Mark>()
  private val slop = ViewConfiguration.get(context).scaledTouchSlop
  private var drawing: Mark? = null
  private var penDown = false
  private var startX = 0f
  private var startY = 0f
  private var lastX = 0f
  private var lastY = 0f
  private var span = 0f
  private val viewport = PhotoViewport()
  var rectangle = false

  init {
    setWillNotDraw(false)
  }

  fun load(data: Map<String, String>) {
    val id = data["id"] ?: return
    val base64 = data["base64"] ?: return
    // Expo can reapply imageData when only the tool changed.
    if (imageId == id) return
    imageId = id
    decoding?.cancel()
    photo = null
    clear()
    decoding = scope.launch {
      try {
        val bitmap = withContext(Dispatchers.Default) { decodePhoto(base64) }
        photo = bitmap
        fit()
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Exception) {
        onImageError(Unit)
      } catch (error: OutOfMemoryError) {
        onImageError(Unit)
      }
    }
  }

  private fun fit() {
    val image = photo ?: return
    if (width == 0 || height == 0) return
    viewport.fit(width, height, image.width, image.height)
    invalidate()
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    fit()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val bitmap = photo ?: return
    canvas.save()
    canvas.translate(viewport.left, viewport.top)
    canvas.scale(viewport.scale, viewport.scale)
    canvas.clipRect(0, 0, bitmap.width, bitmap.height)
    canvas.drawBitmap(bitmap, 0f, 0f, photoPaint)
    for (mark in marks) mark.draw(canvas)
    drawing?.draw(canvas)
    canvas.restore()
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    val image = photo ?: return false
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        parent?.requestDisallowInterceptTouchEvent(true)
        startX = viewport.imageX(event.x)
        startY = viewport.imageY(event.y)
        penDown = startX in 0f..image.width.toFloat() && startY in 0f..image.height.toFloat()
      }
      MotionEvent.ACTION_POINTER_DOWN, MotionEvent.ACTION_POINTER_UP -> {
        // Discard the first finger's provisional stroke for the entire pinch.
        penDown = false
        drawing = null
        span = 0f
        if (event.actionMasked == MotionEvent.ACTION_POINTER_DOWN) transform(event)
      }
      MotionEvent.ACTION_MOVE -> {
        if (event.pointerCount >= 2) transform(event)
        else if (penDown) drawTo(event.x, event.y)
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        if (event.actionMasked == MotionEvent.ACTION_UP && penDown && drawing != null) {
          drawTo(event.x, event.y)
          drawing?.let { marks.add(it) }
          changed()
        }
        drawing = null
        penDown = false
        parent?.requestDisallowInterceptTouchEvent(false)
      }
    }
    invalidate()
    return true
  }

  private fun transform(event: MotionEvent) {
    val x = (event.getX(0) + event.getX(1)) / 2
    val y = (event.getY(0) + event.getY(1)) / 2
    val distance = hypot(event.getX(0) - event.getX(1), event.getY(0) - event.getY(1))
    if (span > 0f) viewport.zoom(lastX, lastY, x, y, distance / span)
    lastX = x
    lastY = y
    span = distance
  }

  private fun drawTo(screenX: Float, screenY: Float) {
    val x = viewport.imageX(screenX)
    val y = viewport.imageY(screenY)
    if (drawing == null) {
      if (hypot(x - startX, y - startY) * viewport.scale < slop) return
      val path = Path().apply { moveTo(startX, startY) }
      drawing = Mark(path, 3 * resources.displayMetrics.density / viewport.scale)
    }
    val path = drawing!!.path
    if (rectangle) {
      path.rewind()
      path.addRect(min(startX, x), min(startY, y), max(startX, x), max(startY, y), Path.Direction.CW)
    } else {
      path.lineTo(x, y)
    }
  }

  private fun changed() {
    invalidate()
    onMarkupChange(mapOf("count" to marks.size))
  }

  fun undo() {
    marks.removeLastOrNull()
    changed()
  }

  fun clear() {
    drawing = null
    penDown = false
    marks.clear()
    changed()
  }

  fun exportImage(maxBytes: Int, promise: Promise) {
    val bitmap = photo
    if (bitmap == null || marks.isEmpty()) {
      promise.reject("E_NO_MARKUP", "There is no markup to export.", null)
      return
    }
    // Committed strokes are immutable. Snapshot before leaving the UI thread.
    val snapshot = marks.toList()
    scope.launch {
      try {
        val result = withContext(Dispatchers.Default) { exportPhoto(bitmap, snapshot, maxBytes) }
        promise.resolve(result)
      } catch (error: Exception) {
        promise.reject("E_MARKUP_EXPORT", "Could not export the image.", error)
      } catch (error: OutOfMemoryError) {
        promise.reject("E_MARKUP_EXPORT", "Not enough memory to export the image.", error)
      }
    }
  }

  fun dispose() {
    scope.cancel()
    photo = null
    marks.clear()
  }
}
