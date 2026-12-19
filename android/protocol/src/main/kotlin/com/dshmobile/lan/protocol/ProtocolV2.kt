package com.dshmobile.lan.protocol

import java.io.ByteArrayOutputStream
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Byte-level primitives for DSH mobile protocol v2.
 *
 * This file deliberately mirrors dsh-mobile-plugin-app-v0.5.201/lib/shared/e2ee.js:
 * HKDF-SHA256, AES-256-GCM and HMAC-SHA256 only. It does not know about HTTP,
 * routes, clock windows or replay tables.
 */
object ProtocolV2 {
    const val PROTO_VERSION = 2
    const val NONCE_BYTES = 12
    const val TAG_BYTES = 16
    const val KEY_BYTES = 32
    const val TICKET_BYTES = 32

    private const val HMAC_SHA256 = "HmacSHA256"
    private val UTF_8 = Charsets.UTF_8

    data class SessionKeys(val up: ByteArray, val down: ByteArray, val sig: ByteArray)

    /** RFC 5869 HKDF with SHA-256. An empty salt is HashLen (32) zero bytes. */
    fun hkdfSha256(
        ikm: ByteArray,
        salt: ByteArray,
        info: ByteArray,
        length: Int = KEY_BYTES,
    ): ByteArray {
        require(length in 1..(255 * 32)) { "invalid HKDF output length: $length" }
        val effectiveSalt = if (salt.isEmpty()) ByteArray(32) else salt
        val extract = Mac.getInstance(HMAC_SHA256)
        extract.init(SecretKeySpec(effectiveSalt, HMAC_SHA256))
        val prk = extract.doFinal(ikm)

        val okm = ByteArrayOutputStream(length)
        var previous = ByteArray(0)
        var counter = 1
        while (okm.size() < length) {
            val expand = Mac.getInstance(HMAC_SHA256)
            expand.init(SecretKeySpec(prk, HMAC_SHA256))
            expand.update(previous)
            expand.update(info)
            expand.update(counter.toByte())
            previous = expand.doFinal()
            okm.write(previous, 0, minOf(previous.size, length - okm.size()))
            counter++
        }
        return okm.toByteArray()
    }

    fun derivePairKey(ticket: ByteArray, instanceId: String): ByteArray {
        require(ticket.size == TICKET_BYTES) { "ticket must be $TICKET_BYTES bytes" }
        return hkdfSha256(
            ikm = ticket,
            salt = instanceId.toByteArray(UTF_8),
            info = "dsh-pair-v2".toByteArray(UTF_8),
            length = KEY_BYTES,
        )
    }

    fun deriveSessionKeys(deviceKey: ByteArray): SessionKeys {
        require(deviceKey.size == KEY_BYTES) { "deviceKey must be $KEY_BYTES bytes" }
        val salt = ByteArray(0)
        return SessionKeys(
            up = hkdfSha256(deviceKey, salt, "dsh-v2|up".toByteArray(UTF_8)),
            down = hkdfSha256(deviceKey, salt, "dsh-v2|down".toByteArray(UTF_8)),
            sig = hkdfSha256(deviceKey, salt, "dsh-v2|sig".toByteArray(UTF_8)),
        )
    }
}
