package com.dshmobile.lan.client

import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale

/**
 * Small dependency-free transport that works on JDK 17 and Android API 26.
 * Redirects are never followed: credentials and tickets must not move hosts.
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
        val connection = URL(url).openConnection() as HttpURLConnection
        try {
            connection.requestMethod = method
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.connectTimeout = connectTimeoutMs
            connection.readTimeout = readTimeoutMs
            for ((name, value) in headers) connection.setRequestProperty(name, value)

            if (body != null) {
                connection.doOutput = true
                connection.setFixedLengthStreamingMode(body.size)
                connection.outputStream.use { it.write(body) }
            }

            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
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
