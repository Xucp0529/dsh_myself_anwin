package com.dshmobile.lan.client

import java.io.IOException
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URL
import java.util.Locale

/**
 * Small dependency-free transport that works on JDK 17 and Android API 26.
 * Redirects are never followed and the platform proxy selector is bypassed:
 * credentials and tickets must only travel directly to the paired LAN host.
 */
class JvmHttpTransport(
    private val connectTimeoutMs: Int = 5_000,
    private val readTimeoutMs: Int = 15_000,
) : HttpTransport {
    override fun execute(
        method: String,
        url: String,
        headers: Map<String, String>,
        body: ByteArray?,
    ): HttpResult {
        val connection = URL(url).openConnection(Proxy.NO_PROXY) as HttpURLConnection
        try {
            connection.requestMethod = method
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.connectTimeout = connectTimeoutMs
            connection.readTimeout = readTimeoutMs
            for ((name, value) in headers) connection.setRequestProperty(name, value)

            if (body != null) {
                connection.doOutput = true
                // Bodies here are small and bounded by the host (24 KiB pairing /
                // 256 KiB guarded). Do not use fixed-length streaming: the JDK
                // HttpURLConnection discards a 401 error body in streaming mode.
                connection.outputStream.use { it.write(body) }
            }

            val status = connection.responseCode
            val stream = if (status in 200..299) {
                connection.inputStream
            } else {
                // The JDK handler only exposes the error body after inputStream has
                // been attempted for some 401 responses (even though content-length
                // is present). Try it once, then re-check errorStream.
                var error = connection.errorStream
                if (error == null) {
                    error = try {
                        connection.inputStream
                    } catch (_: IOException) {
                        connection.errorStream
                    }
                }
                error
            }
            val responseBody = stream?.use { it.readBytes() } ?: ByteArray(0)
            val responseHeaders = buildMap {
                for ((name, values) in connection.headerFields) {
                    if (name != null) put(name.lowercase(Locale.ROOT), values.firstOrNull().orEmpty())
                }
            }
            return HttpResult(status, responseHeaders, responseBody)
        } finally {
            connection.disconnect()
        }
    }
}
