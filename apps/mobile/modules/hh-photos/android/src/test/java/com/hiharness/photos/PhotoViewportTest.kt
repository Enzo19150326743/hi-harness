package com.hiharness.photos

import org.junit.Assert.assertEquals
import org.junit.Test

class PhotoViewportTest {
  @Test
  fun pinchAndPanKeepMarksAtTheSameImagePixel() {
    val view = PhotoViewport()
    view.fit(400, 600, 800, 800)
    assertEquals(0f, view.imageY(100f), 0.001f)
    val x = view.imageX(160f)
    val y = view.imageY(280f)
    view.zoom(160f, 280f, 200f, 300f, 2f)
    assertEquals(x, view.imageX(200f), 0.001f)
    assertEquals(y, view.imageY(300f), 0.001f)
    view.zoom(200f, 300f, 230f, 325f, 1f)
    assertEquals(x, view.imageX(230f), 0.001f)
    assertEquals(y, view.imageY(325f), 0.001f)
  }

  @Test
  fun clampsZoomAndCentersTheLetterboxedAxis() {
    val view = PhotoViewport()
    view.fit(400, 600, 1600, 400)
    view.zoom(0f, 0f, 1000f, -1000f, 12f)
    assertEquals(1.25f, view.scale, 0f)
    assertEquals(0f, view.left, 0f)
    assertEquals(50f, view.top, 0f)
    view.zoom(100f, 50f, -10f, 40f, 0.01f)
    assertEquals(0.25f, view.scale, 0f)
    assertEquals(250f, view.top, 0f)
  }
}
