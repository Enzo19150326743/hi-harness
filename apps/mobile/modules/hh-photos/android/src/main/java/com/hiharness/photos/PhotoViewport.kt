package com.hiharness.photos

// Store paths in image pixels, independent of the view size and current zoom.
internal class PhotoViewport {
  private var width = 0f
  private var height = 0f
  private var imageWidth = 0f
  private var imageHeight = 0f
  private var fitScale = 1f
  var scale = 1f
    private set
  var left = 0f
    private set
  var top = 0f
    private set

  fun fit(w: Int, h: Int, pixelsWide: Int, pixelsHigh: Int) {
    width = w.toFloat()
    height = h.toFloat()
    imageWidth = pixelsWide.toFloat()
    imageHeight = pixelsHigh.toFloat()
    fitScale = minOf(width / imageWidth, height / imageHeight)
    scale = fitScale
    left = (width - imageWidth * scale) / 2
    top = (height - imageHeight * scale) / 2
  }

  fun imageX(x: Float) = (x - left) / scale
  fun imageY(y: Float) = (y - top) / scale

  fun zoom(fromX: Float, fromY: Float, toX: Float, toY: Float, factor: Float) {
    val x = imageX(fromX)
    val y = imageY(fromY)
    scale = (scale * factor).coerceIn(fitScale, 5 * fitScale)
    left = bounded(toX - x * scale, width - imageWidth * scale)
    top = bounded(toY - y * scale, height - imageHeight * scale)
  }

  private fun bounded(offset: Float, gap: Float) =
    if (gap >= 0f) gap / 2 else offset.coerceIn(gap, 0f)
}
