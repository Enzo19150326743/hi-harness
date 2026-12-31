package com.hiharness.photos

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.media.ExifInterface
import android.os.Build
import android.util.Base64
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.util.UUID
import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.sqrt

internal class Mark(val path: Path, width: Float) {
  private val pen = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.rgb(255, 48, 41)
    style = Paint.Style.STROKE
    strokeWidth = width
    strokeCap = Paint.Cap.ROUND
    strokeJoin = Paint.Join.ROUND
  }

  fun draw(canvas: Canvas) = canvas.drawPath(path, pen)
}

// Bound decoded pixels independently of the compressed attachment size.
// The editor and the export each need a bitmap, plus space for PNG and Base64.
internal fun decodePhoto(base64: String): Bitmap {
  val bytes = Base64.decode(base64, Base64.DEFAULT)
  val limit = minOf(4096, sqrt(Runtime.getRuntime().maxMemory() / 32.0).toInt())
  if (Build.VERSION.SDK_INT >= 28) {
    val source = ImageDecoder.createSource(ByteBuffer.wrap(bytes))
    return ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
      decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
      val scale = limit.toFloat() / max(info.size.width, info.size.height)
      if (scale < 1) {
        decoder.setTargetSize(
          (info.size.width * scale).roundToInt().coerceAtLeast(1),
          (info.size.height * scale).roundToInt().coerceAtLeast(1)
        )
      }
    }
  }

  val options = BitmapFactory.Options().apply {
    inJustDecodeBounds = true
    inSampleSize = 1
  }
  BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
  require(options.outWidth > 0 && options.outHeight > 0)
  while (max(options.outWidth, options.outHeight) / options.inSampleSize > limit) {
    options.inSampleSize *= 2
  }
  options.inJustDecodeBounds = false
  val bitmap = requireNotNull(BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options))
  if (options.outMimeType != "image/jpeg") return bitmap
  val orientation = ExifInterface(ByteArrayInputStream(bytes))
    .getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
  val transform = Matrix()
  when (orientation) {
    ExifInterface.ORIENTATION_ROTATE_90 -> transform.setRotate(90f)
    ExifInterface.ORIENTATION_ROTATE_180 -> transform.setRotate(180f)
    ExifInterface.ORIENTATION_ROTATE_270 -> transform.setRotate(270f)
    ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> transform.setScale(-1f, 1f)
    ExifInterface.ORIENTATION_FLIP_VERTICAL -> transform.setScale(1f, -1f)
    ExifInterface.ORIENTATION_TRANSPOSE -> transform.setValues(floatArrayOf(0f, 1f, 0f, 1f, 0f, 0f, 0f, 0f, 1f))
    ExifInterface.ORIENTATION_TRANSVERSE -> transform.setValues(floatArrayOf(0f, -1f, 0f, -1f, 0f, 0f, 0f, 0f, 1f))
    else -> return bitmap
  }
  return Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, transform, true)
}

private class PngBuffer(private val limit: Int) : ByteArrayOutputStream() {
  var overflow = false
    private set

  override fun write(bytes: ByteArray, offset: Int, length: Int) {
    if (length > limit - count) overflow = true
    if (!overflow) super.write(bytes, offset, length)
  }

  override fun write(value: Int) {
    if (count == limit) overflow = true
    if (!overflow) super.write(value)
  }

  fun base64(): String = Base64.encodeToString(buf, 0, count, Base64.NO_WRAP)
}

private fun renderPng(original: Bitmap, marks: List<Mark>, side: Int, limit: Int): String? {
  val ratio = minOf(1f, side.toFloat() / max(original.width, original.height))
  val bitmap = Bitmap.createBitmap(
    (original.width * ratio).roundToInt().coerceAtLeast(1),
    (original.height * ratio).roundToInt().coerceAtLeast(1),
    Bitmap.Config.ARGB_8888
  )
  try {
    val canvas = Canvas(bitmap)
    canvas.scale(bitmap.width.toFloat() / original.width, bitmap.height.toFloat() / original.height)
    canvas.drawBitmap(original, 0f, 0f, Paint(Paint.FILTER_BITMAP_FLAG))
    for (mark in marks) mark.draw(canvas)
    val output = PngBuffer(limit)
    check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, output))
    return if (output.overflow) null else output.base64()
  } finally {
    bitmap.recycle()
  }
}

internal fun exportPhoto(original: Bitmap, marks: List<Mark>, maxBytes: Int): Map<String, String> {
  val limit = minOf(maxBytes, 20 * 1024 * 1024)
  require(limit > 0)
  val png = renderPng(original, marks, 4096, limit)
    ?: checkNotNull(renderPng(original, marks, sqrt(limit / 5.0).toInt(), limit))
  return mapOf(
    "id" to UUID.randomUUID().toString(),
    "base64" to png,
    "thumbnail" to renderPng(original, marks, 112, limit).orEmpty()
  )
}
