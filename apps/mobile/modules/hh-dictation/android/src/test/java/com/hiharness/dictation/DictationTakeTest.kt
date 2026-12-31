package com.hiharness.dictation

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DictationTakeTest {
  @Test
  fun commitsEachUtteranceOnceAndRevisesOnlyItsTail() {
    val take = DictationTake()
    assertTrue(take.update("第一"))
    assertTrue(take.update("第一句"))
    assertFalse(take.update("第一句 "))
    assertFalse(take.update(""))
    assertEquals("segment" to "第一句。", take.result("第一句。"))
    assertEquals("", take.partial)
    assertEquals("segment" to "第二句", take.result("第二句"))
    take.update("第三句")
    take.finish()
    assertEquals("final" to "第三句", take.result(""))
  }

  @Test
  fun releasingBetweenSegmentsDoesNotReplayTheLastResult() {
    val take = DictationTake()
    take.update("hello")
    assertEquals("segment" to "hello", take.result(""))
    take.finish()
    assertEquals("final" to "", take.result(""))
  }

  @Test
  fun emptyRecognitionDoesNotLoopAndFinalOnlyProvidersWork() {
    assertEquals("error" to "noSpeech", DictationTake().result(""))
    val take = DictationTake()
    take.finish()
    assertEquals("final" to "hello", take.result("hello"))
  }

  @Test
  fun boundsMeterSamplesAndRejectsInvalidLevels() {
    assertEquals(0f, normalizedLevel(-2f), 0f)
    assertEquals(0f, normalizedLevel(Float.NaN), 0f)
    assertEquals(0.5f, normalizedLevel(5f), 0.001f)
    assertEquals(1f, normalizedLevel(14f), 0f)
  }
}
