package com.hiharness.computeruse

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.suspendCancellableCoroutine
import java.io.IOException
import java.net.InetAddress
import java.net.NetworkInterface
import kotlin.coroutines.resume

internal fun isLocalAdbHost(host: InetAddress): Boolean =
  host.isLoopbackAddress || NetworkInterface.getByInetAddress(host) != null

@Suppress("DEPRECATION")
internal suspend fun localAdbPort(context: Context, pairing: Boolean): Int {
  val manager = context.getSystemService(NsdManager::class.java) ?: throw IOException("NSD unavailable")
  val type = if (pairing) "_adb-tls-pairing._tcp" else "_adb-tls-connect._tcp"
  val found = Channel<NsdServiceInfo>(Channel.BUFFERED)
  val discovery = object : NsdManager.DiscoveryListener {
    override fun onDiscoveryStarted(type: String) = Unit
    override fun onDiscoveryStopped(type: String) = Unit
    override fun onStopDiscoveryFailed(type: String, error: Int) = Unit
    override fun onServiceLost(service: NsdServiceInfo) = Unit
    override fun onStartDiscoveryFailed(type: String, error: Int) {
      found.close(IOException("Could not discover $type ($error)"))
    }
    override fun onServiceFound(service: NsdServiceInfo) {
      found.trySend(service)
    }
  }

  manager.discoverServices(type, NsdManager.PROTOCOL_DNS_SD, discovery)
  try {
    // Android 12 allows only one active resolution at a time.
    while (true) {
      val service = manager.resolve(found.receive()) ?: continue
      val hosts = if (Build.VERSION.SDK_INT >= 34) service.hostAddresses else listOfNotNull(service.host)
      if (service.port in 1..65535 && hosts.any(::isLocalAdbHost)) return service.port
    }
  } finally {
    try {
      manager.stopServiceDiscovery(discovery)
    } catch (_: IllegalArgumentException) {
      // NSD unregisters the listener itself if discovery fails to start.
    }
  }
}

@Suppress("DEPRECATION")
private suspend fun NsdManager.resolve(service: NsdServiceInfo): NsdServiceInfo? =
  suspendCancellableCoroutine { result ->
    val listener = object : NsdManager.ResolveListener {
      override fun onServiceResolved(info: NsdServiceInfo) = result.resume(info)
      override fun onResolveFailed(info: NsdServiceInfo, error: Int) {
        result.resume(null)
      }
    }
    resolveService(service, listener)
    if (Build.VERSION.SDK_INT >= 34) result.invokeOnCancellation {
      try {
        stopServiceResolution(listener)
      } catch (_: IllegalArgumentException) {
        // The callback completed before cancellation.
      }
    }
  }
