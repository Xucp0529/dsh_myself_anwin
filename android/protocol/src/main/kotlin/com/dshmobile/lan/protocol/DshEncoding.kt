package com.dshmobile.lan.protocol

import java.util.Base64

/**
 * Encoding helpers for protocol v2. Kept strict on purpose: a malformed string
 * must be rejected, not silently decoded into different bytes.
 */
object DshEncoding {
    private val BASE64URL = Regex("^[A-Za-z0-9_-]*={0,2}$")
    private val BASE64 = Regex("^[A-Za-z0-9+/]*={0,2}$")

    fun base64Url(bytes: ByteArray): String =
        Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

    fun decodeBase64Url(text: String): ByteArray {
        require(BASE64URL.matches(text)) { "bad base64url" }
        return try {
            Base64.getUrlDecoder().decode(text)
        } catch (error: IllegalArgumentException) {
            throw IllegalArgumentException("bad base64url", error)
        }
    }

    fun base64(bytes: ByteArray): String = Base64.getEncoder().encodeToString(bytes)

    fun decodeBase64(text: String): ByteArray {
        require(BASE64.matches(text)) { "bad base64" }
        return try {
            Base64.getDecoder().decode(text)
        } catch (error: IllegalArgumentException) {
            throw IllegalArgumentException("bad base64", error)
        }
    }
}
