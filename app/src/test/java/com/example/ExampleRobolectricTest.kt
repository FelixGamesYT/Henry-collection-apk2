package com.example

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class ExampleRobolectricTest {

  @Test
  fun `read string from context`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val appName = context.getString(R.string.app_name)
    assertEquals("Henry Legacy", appName)
  }

  @Test
  fun `verify web launcher assets are bundled`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val rootAssets = context.assets.list("www")?.toSet() ?: emptySet()
    assertTrue("index.html missing in assets/www", rootAssets.contains("index.html"))
    val images = context.assets.list("www/assets/images")?.toSet() ?: emptySet()
    assertEquals(6, images.size)
  }
}
