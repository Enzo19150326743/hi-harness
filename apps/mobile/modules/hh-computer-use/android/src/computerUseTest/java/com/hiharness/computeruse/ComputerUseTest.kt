package com.hiharness.computeruse

import android.accessibilityservice.AccessibilityService
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class ComputerUseTest {
  @Test
  fun screenReadsAndNavigationCanOmitTheWindowButInputsCannot() {
    val screen = setOf("type")
    for (type in listOf("observe", "windows")) {
      assertEquals(true, validAction(type, screen))
      assertEquals(false, validAction(type, screen + "windowId"))
    }
    assertEquals(false, validAction("observe", screen + "appId"))
    assertEquals(false, validAction("open", screen))
    assertEquals(false, validAction("click", screen + setOf("x", "y")))
    assertEquals(false, validAction("type", screen + "text"))
    assertEquals(true, validAction("key", screen + "key"))
    assertEquals(false, validAction("key", screen + setOf("key", "appId")))
    assertEquals(false, validAction("key", screen + setOf("key", "modifiers")))
    assertEquals(AccessibilityService.GLOBAL_ACTION_BACK, navigationAction("Back"))
    assertEquals(AccessibilityService.GLOBAL_ACTION_HOME, navigationAction("home"))
    assertEquals(AccessibilityService.GLOBAL_ACTION_RECENTS, navigationAction("recents"))
    assertEquals(null, navigationAction("enter"))
    assertEquals(null, navigationAction("notifications"))
  }

  @Test
  fun focusCanMoveToANewActivityButWaitingIsBounded() = runBlocking {
    var reads = 0
    val window = awaitFocus(1500) { if (++reads < 3) null else 12 }
    assertEquals(12, window)
    assertEquals(3, reads)
    assertEquals(null, awaitFocus<Int>(100) { null })
  }

  @Test
  fun stoppingCancelsFocusPolling() {
    assertThrows(CancellationException::class.java) {
      runBlocking { awaitFocus<Int>(1500) { throw CancellationException() } }
    }
  }

  @Test
  fun acceptsOnlyTheExposedWindowActionsAndFields() {
    val window = setOf("type", "appId", "windowId")
    assertEquals(true, validAction("status", setOf("type")))
    assertEquals(false, validAction("status", window))
    assertEquals(true, validAction("release", setOf("type")))
    assertEquals(true, validAction("observe", window))
    assertEquals(true, validAction("click", window + setOf("x", "y")))
    assertEquals(false, validAction("click", window))
    val point = window + setOf("x", "y")
    val path = window + setOf("fromX", "fromY", "toX", "toY")
    assertEquals(true, validAction("double_click", point))
    assertEquals(false, validAction("double_click", point + "durationMs"))
    assertEquals(true, validAction("long_press", point))
    assertEquals(true, validAction("long_press", point + "durationMs"))
    assertEquals(true, validAction("swipe", path))
    assertEquals(true, validAction("swipe", path + "durationMs"))
    assertEquals(false, validAction("swipe", path - "toY" + "durationMs"))
    assertEquals(true, validAction("drag", path))
    assertEquals(true, validAction("drag", path + "durationMs"))
    assertEquals(false, validAction("drag", path - "toY"))
    assertEquals(false, validAction("key", window + setOf("key", "modifiers")))
    assertEquals(false, validAction("observe", window + "outputPath"))
    assertEquals(false, validAction("unknown", window))
  }

  @Test
  fun waitsOnlyForRecentUiChangesAndCapsContinuousAnimation() {
    assertEquals(0L, remainingSettleMs(now = 1300, input = 1000, change = 1050))
    assertEquals(150L, remainingSettleMs(now = 1300, input = 1000, change = 1250))
    assertEquals(50L, remainingSettleMs(now = 2150, input = 1000, change = 2150))
    assertEquals(0L, remainingSettleMs(now = 2200, input = 1000, change = 2200))
  }

  @Test
  fun limitsGestureDurationsToWholeMilliseconds() {
    assertEquals(100L, gestureDuration(100, 100))
    assertEquals(2000L, gestureDuration(2000.0, 500))
    for (invalid in listOf(499, 500.5, 2001, Double.NaN))
      assertThrows(IllegalArgumentException::class.java) { gestureDuration(invalid, 500) }
  }

  @Test
  fun limitsGestureCoordinatesToWindowPixels() {
    assertEquals(0, coordinate(0, 100))
    assertEquals(99, coordinate(99.9, 100))
    for (invalid in listOf(-0.1, 100, 100.5, Double.NaN, Double.POSITIVE_INFINITY))
      assertThrows(IllegalArgumentException::class.java) { coordinate(invalid, 100) }
  }
}
