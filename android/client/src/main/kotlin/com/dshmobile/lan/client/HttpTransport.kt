package com.dshmobile.lan.client

/** The only outbound boundary used by [LanHostClient]. */
interface HttpTransport {
    fun execute(
        method: String,
        url: String,
        headers: Map<String, String>,
        body: ByteArray?,
    ): HttpResult
}

data class HttpResult(
    val status: Int,
    val headers: Map<String, String>,
    val body: ByteArray,
)
