package com.hiharness.photos

import android.content.ContentValues
import android.content.Context
import android.graphics.BitmapFactory
import android.media.MediaScannerConnection
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume

// Save the delivered bytes directly, including animated frames and metadata.
internal suspend fun saveOriginal(context: Context, base64: String) {
  val bytes = Base64.decode(base64, Base64.DEFAULT)
  val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
  BitmapFactory.decodeStream(ByteArrayInputStream(bytes), null, bounds)
  require(bounds.outWidth > 0 && bounds.outHeight > 0)
  val mime = bounds.outMimeType
  val extension = when (mime) {
    "image/jpeg" -> "jpg"
    "image/png", "image/webp", "image/gif" -> mime.substringAfter('/')
    else -> throw IOException("Invalid image")
  }
  val name = "HH-${UUID.randomUUID()}.$extension"
  if (Build.VERSION.SDK_INT >= 29) {
    val resolver = context.contentResolver
    val values = ContentValues().apply {
      put(MediaStore.Images.Media.DISPLAY_NAME, name)
      put(MediaStore.Images.Media.MIME_TYPE, mime)
      put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES)
      put(MediaStore.Images.Media.IS_PENDING, 1)
    }
    val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
      ?: throw IOException("Cannot create photo")
    var published = false
    try {
      val stream = resolver.openOutputStream(uri) ?: throw IOException("Cannot write photo")
      stream.use { it.write(bytes) }
      values.clear()
      values.put(MediaStore.Images.Media.IS_PENDING, 0)
      published = resolver.update(uri, values, null, null) == 1
      if (!published) throw IOException("Cannot publish photo")
    } finally {
      if (!published) resolver.delete(uri, null, null)
    }
  } else {
    @Suppress("DEPRECATION")
    val directory = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES)
    if (!directory.isDirectory && !directory.mkdirs()) throw IOException("Cannot open Pictures")
    val file = File(directory, name)
    var indexed = false
    try {
      file.writeBytes(bytes)
      indexed = suspendCancellableCoroutine { continuation ->
        MediaScannerConnection.scanFile(context, arrayOf(file.absolutePath), arrayOf(mime)) { _, uri ->
          continuation.resume(uri != null)
        }
      }
      if (!indexed) throw IOException("Cannot index photo")
    } finally {
      if (!indexed) file.delete()
    }
  }
}
