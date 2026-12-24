package com.hiharness.photos

import android.Manifest
import android.os.Build
import expo.modules.interfaces.permissions.PermissionsStatus
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlin.coroutines.resume

class HhPhotosModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("HhPhotos")

    AsyncFunction("saveImage") Coroutine { base64: String ->
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      if (Build.VERSION.SDK_INT < 29 && !canWritePhotos()) {
        "denied"
      } else {
        withContext(Dispatchers.IO) { saveOriginal(context, base64) }
        "saved"
      }
    }

    View(MarkupView::class) {
      Events("onMarkupChange", "onImageError")
      Prop("imageData") { view: MarkupView, data: Map<String, String> -> view.load(data) }
      Prop("tool") { view: MarkupView, tool: String -> view.rectangle = tool == "rectangle" }
      AsyncFunction("undo") { view: MarkupView -> view.undo() }
      AsyncFunction("clear") { view: MarkupView -> view.clear() }
      AsyncFunction("exportImage") { view: MarkupView, maxBytes: Int, promise: Promise ->
        view.exportImage(maxBytes, promise)
      }
      OnViewDestroys { view -> view.dispose() }
    }
  }

  private suspend fun canWritePhotos() = withContext(Dispatchers.Main) {
    val manager = appContext.permissions ?: throw Exceptions.PermissionsModuleNotFound()
    val permission = Manifest.permission.WRITE_EXTERNAL_STORAGE
    suspendCancellableCoroutine<Boolean> { continuation ->
      manager.askForPermissions({ result ->
        continuation.resume(result[permission]?.status == PermissionsStatus.GRANTED)
      }, permission)
    }
  }
}
