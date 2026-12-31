package com.hiharness.computeruse

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.os.SystemClock
import android.view.MotionEvent
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

// The chat owns this view. The task owns the display, even while the view is hidden.
internal class ComputerUsePreview(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private var screen: BackgroundDisplay? = null
  private var manual: () -> Boolean = { false }
  private var bitmap: Bitmap? = null
  private val paint = Paint(Paint.FILTER_BITMAP_FLAG)
  private val area = Rect()
  private var pending = false
  private var nextDraw = 0L
  private val refresh = Runnable {
    pending = false
    val source = screen ?: return@Runnable
    val frame = bitmap ?: Bitmap.createBitmap(source.width, source.height, Bitmap.Config.ARGB_8888)
    if (source.copyFrame(frame)) {
      bitmap = frame
      nextDraw = SystemClock.uptimeMillis() + 100
      invalidate()
    }
  }
  private val onFrame: () -> Unit = {
    if (!pending && isShown && windowVisibility == VISIBLE) {
      pending = true
      postDelayed(refresh, (nextDraw - SystemClock.uptimeMillis()).coerceAtLeast(0L))
    }
  }

  init { setWillNotDraw(false) }

  fun bind(source: BackgroundDisplay?, canTouch: () -> Boolean) {
    unbind()
    screen = source
    manual = canTouch
    if (isAttachedToWindow) connect()
  }

  private fun connect() {
    screen?.onFrame = onFrame
    onFrame()
  }

  private fun disconnect() {
    if (screen?.onFrame === onFrame) {
      screen?.cancelPreviewTouch()
      screen?.onFrame = null
    }
    removeCallbacks(refresh)
    pending = false
    bitmap = null
  }

  fun unbind() {
    disconnect()
    screen = null
    manual = { false }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    connect()
  }

  override fun onDetachedFromWindow() {
    disconnect()
    super.onDetachedFromWindow()
  }

  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(visibility)
    if (visibility == VISIBLE && screen != null) onFrame()
    else if (screen?.onFrame === onFrame) screen?.cancelPreviewTouch()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    area.set(0, 0, width, height)
    bitmap?.let { canvas.drawBitmap(it, null, area, paint) }
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    val source = screen ?: return false
    if (!manual() || !source.connected || !context.unlocked()) {
      source.cancelPreviewTouch()
      return false
    }
    if (event.actionMasked !in MotionEvent.ACTION_DOWN..MotionEvent.ACTION_CANCEL) return true
    parent.requestDisallowInterceptTouchEvent(true)
    val x = (event.x * source.width / width).coerceIn(0f, source.width - 1f)
    val y = (event.y * source.height / height).coerceIn(0f, source.height - 1f)
    return source.previewTouch(event.actionMasked, event.downTime, x, y)
  }
}
