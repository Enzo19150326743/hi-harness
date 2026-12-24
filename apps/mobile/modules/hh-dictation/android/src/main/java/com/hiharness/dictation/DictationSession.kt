package com.hiharness.dictation

import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.annotation.RequiresApi
import java.util.Locale

// Commands, permission results and recognition callbacks all run on the main thread.
internal class DictationSession(
  val id: String,
  private val context: Context,
  private val language: String,
  private val emit: (Map<String, Any>) -> Unit
) {
  private val main = Handler(Looper.getMainLooper())
  private val take = DictationTake()
  private var engine: SpeechRecognizer? = null
  private var localOnly = false
  private var capturing = false
  private var closed = false
  val isListening get() = capturing && !take.finishing && !closed
  private var waitingForResult = false
  private var lastMeterAt = 0L
  private val timeout = Runnable { fail("timeout") }
  private val request = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
    putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
    putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
    putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
    putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
  }

  fun prepare(local: Boolean, system: Boolean) {
    // When online recognition is disabled, never fall back to a provider
    // that can ignore EXTRA_PREFER_OFFLINE.
    if (!system || !local || Build.VERSION.SDK_INT < 33) {
      ready(!system)
      return
    }
    // Only choose the dedicated local engine automatically for installed languages.
    // Some OEM services don't implement capability checks.
    try {
      checkLocalLanguage()
    } catch (error: UnsupportedOperationException) {
      main.removeCallbacksAndMessages(null)
      releaseEngine()
      ready(false)
    } catch (error: SecurityException) {
      fail("micDenied")
    } catch (error: IllegalStateException) {
      fail("unavailable")
    }
  }

  @RequiresApi(33)
  private fun checkLocalLanguage() {
    val probe = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
    engine = probe
    fun complete(installed: Boolean) {
      if (engine !== probe) return
      main.removeCallbacksAndMessages(null)
      releaseEngine()
      ready(installed)
    }
    main.postDelayed({ complete(false) }, 2000)
    probe.checkRecognitionSupport(request, context.mainExecutor, object : RecognitionSupportCallback {
      override fun onSupportResult(support: RecognitionSupport) {
        val requested = Locale.forLanguageTag(language)
        complete(support.installedOnDeviceLanguages.any { tag ->
          val match = Locale.forLanguageTag(tag)
          match.language == requested.language &&
            (match.country.isEmpty() || match.country == requested.country)
        })
      }
      override fun onError(error: Int) = complete(false)
    })
  }

  private fun ready(local: Boolean) {
    localOnly = local
    event("ready")
  }

  private fun event(kind: String, text: String = "", reason: String = "") {
    emit(mapOf("id" to id, "kind" to kind, "text" to text, "reason" to reason, "online" to !localOnly))
  }

  fun start(allowOnline: Boolean) {
    if (closed || capturing) return
    if (!allowOnline && !localOnly) return fail("unsupported")
    capturing = true
    listen()
  }

  private fun listen() {
    if (closed || take.finishing) return
    try {
      val recognizer = if (localOnly) {
        if (Build.VERSION.SDK_INT < 31) return fail("unsupported")
        SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
      } else {
        SpeechRecognizer.createSpeechRecognizer(context)
      }
      engine = recognizer
      waitingForResult = false
      recognizer.setRecognitionListener(Listener(recognizer))
      main.postDelayed(timeout, 10000)
      recognizer.startListening(request)
    } catch (error: SecurityException) {
      fail("micDenied")
    } catch (error: UnsupportedOperationException) {
      fail("unsupported")
    } catch (error: IllegalStateException) {
      fail("unavailable")
    }
  }

  private inner class Listener(private val owner: SpeechRecognizer) : RecognitionListener {
    override fun onReadyForSpeech(params: Bundle?) {
      if (engine !== owner || take.finishing) return
      main.removeCallbacks(timeout)
      event("started")
    }

    override fun onRmsChanged(rmsdB: Float) {
      if (engine !== owner || take.finishing) return
      val now = SystemClock.elapsedRealtime()
      if (now - lastMeterAt < 60) return
      lastMeterAt = now
      emit(mapOf("id" to id, "kind" to "level", "level" to normalizedLevel(rmsdB)))
    }

    private fun best(results: Bundle?) =
      results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()

    override fun onPartialResults(partialResults: Bundle?) {
      if (engine !== owner) return
      if (!take.finishing && !waitingForResult) main.removeCallbacks(timeout)
      if (take.update(best(partialResults))) event("partial", take.partial)
    }

    override fun onEndOfSpeech() {
      if (engine !== owner) return
      waitingForResult = true
      waitForResult()
    }

    override fun onResults(results: Bundle?) {
      if (engine === owner) completeSegment(best(results))
    }

    override fun onError(error: Int) {
      if (engine !== owner) return
      when (error) {
        SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> completeSegment("")
        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> fail("micDenied")
        SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED,
        SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> fail("unsupported")
        SpeechRecognizer.ERROR_AUDIO -> fail("noInput")
        SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> fail("timeout")
        else -> fail("unavailable")
      }
    }

    override fun onBeginningOfSpeech() {
      if (engine === owner && !take.finishing) main.removeCallbacks(timeout)
    }
    override fun onBufferReceived(buffer: ByteArray?) = Unit
    override fun onEvent(eventType: Int, params: Bundle?) = Unit
  }

  private fun completeSegment(text: String) {
    main.removeCallbacks(timeout)
    releaseEngine()
    val (kind, value) = take.result(text)
    when (kind) {
      "error" -> fail(value)
      "final" -> {
        cancel()
        event("final", value)
      }
      else -> {
        // Android finalizes one utterance even while the button is held.
        // Start another only after the previous terminal callback has returned.
        event("segment", value)
        main.post { listen() }
      }
    }
  }

  private fun waitForResult() {
    main.removeCallbacks(timeout)
    main.postDelayed(timeout, 3000)
  }

  fun finish() {
    if (closed || !capturing || take.finishing) return
    take.finish()
    val recognizer = engine ?: return completeSegment("")
    waitForResult()
    if (!waitingForResult) {
      try {
        recognizer.stopListening()
      } catch (error: SecurityException) {
        fail("micDenied")
      } catch (error: IllegalStateException) {
        fail("interrupted")
      }
    }
  }

  fun interrupt() {
    if (isListening) fail("interrupted")
  }

  fun fail(reason: String) {
    if (closed) return
    cancel()
    event("error", take.partial, reason)
  }

  private fun releaseEngine() {
    val current = engine
    engine = null
    current?.destroy()
  }

  fun cancel() {
    closed = true
    main.removeCallbacksAndMessages(null)
    releaseEngine()
  }
}
