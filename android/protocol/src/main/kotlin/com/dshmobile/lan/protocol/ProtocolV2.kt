package com.dshmobile.lan.protocol

import java.io.ByteArrayOutputStream
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Locale
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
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
    private const val AES_GCM = "AES/GCM/NoPadding"
    private val UTF_8 = Charsets.UTF_8
    private val secureRandom = SecureRandom()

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

    fun pairAad(instanceId: String): String = "pair|v2|$instanceId"

    fun upAad(method: String, path: String): String = "v2|up|$method|$path"

    fun downAad(method: String, path: String, ts: Long, nonce: String): String =
        "v2|down|$method|$path|$ts|$nonce"

    fun sseAad(path: String, ts: Long, nonce: String, seq: Long): String =
        "v2|down|sse|$path|$ts|$nonce|$seq"

    fun fileAad(path: String, nonce: String, seq: Long): String =
        "v2|down|file|$path|$nonce|$seq"

    fun paramsAad(ts: Long, nonce: String): String = "v2|params|$ts|$nonce"

    /**
     * Seals with a caller-supplied nonce. Output layout: nonce(12) || ciphertext || tag(16).
     * The caller owns nonce uniqueness for a given key.
     */
    fun sealWithNonce(
        key: ByteArray,
        nonce: ByteArray,
        plaintext: ByteArray,
        aad: String,
    ): ByteArray {
        requireKey(key)
        require(nonce.size == NONCE_BYTES) { "nonce must be $NONCE_BYTES bytes" }
        val cipher = Cipher.getInstance(AES_GCM)
        cipher.init(
            Cipher.ENCRYPT_MODE,
            SecretKeySpec(key, "AES"),
            GCMParameterSpec(TAG_BYTES * 8, nonce),
        )
        if (aad.isNotEmpty()) cipher.updateAAD(aad.toByteArray(UTF_8))
        return nonce + cipher.doFinal(plaintext)
    }

    /** Seals with a fresh random 12-byte nonce. */
    fun seal(key: ByteArray, plaintext: ByteArray, aad: String): ByteArray {
        requireKey(key)
        val nonce = ByteArray(NONCE_BYTES).also(secureRandom::nextBytes)
        return sealWithNonce(key, nonce, plaintext, aad)
    }

    /**
     * Opens nonce(12) || ciphertext || tag(16). Authentication failures propagate as
     * AEADBadTagException; no partial plaintext is ever returned.
     */
    fun open(key: ByteArray, sealed: ByteArray, aad: String): ByteArray {
        requireKey(key)
        require(sealed.size >= NONCE_BYTES + TAG_BYTES) { "ciphertext too short" }
        val nonce = sealed.copyOfRange(0, NONCE_BYTES)
        val ciphertextAndTag = sealed.copyOfRange(NONCE_BYTES, sealed.size)
        val cipher = Cipher.getInstance(AES_GCM)
        cipher.init(
            Cipher.DECRYPT_MODE,
            SecretKeySpec(key, "AES"),
            GCMParameterSpec(TAG_BYTES * 8, nonce),
        )
        if (aad.isNotEmpty()) cipher.updateAAD(aad.toByteArray(UTF_8))
        return cipher.doFinal(ciphertextAndTag)
    }

    /**
     * Canonical string signed by X-Dsh-Sig. Everything is taken exactly as sent:
     * query order is preserved and the body digest is hex(sha256(on-the-wire bytes)).
     */
    fun canonicalString(
        method: String,
        path: String,
        query: String,
        ts: Long,
        nonce: String,
        bodyBytes: ByteArray,
    ): String {
        val verb = method.ifBlank { "GET" }.uppercase(Locale.ROOT)
        val digest = MessageDigest.getInstance("SHA-256").digest(bodyBytes).toLowerHex()
        return listOf("v2", verb, path, query, ts.toString(), nonce, digest).joinToString("\n")
    }

    /** HMAC-SHA256 over the canonical string with the sig key, encoded as unpadded base64url. */
    fun sign(keySig: ByteArray, canonical: String): String {
        requireKey(keySig)
        return DshEncoding.base64Url(hmacSha256(keySig, canonical.toByteArray(UTF_8)))
    }

    /** Constant-time comparison. Malformed encodings and wrong lengths return false. */
    fun verifySignature(keySig: ByteArray, canonical: String, presented: String): Boolean {
        requireKey(keySig)
        val got = try {
            DshEncoding.decodeBase64Url(presented)
        } catch (_: IllegalArgumentException) {
            return false
        }
        if (got.size != 32) return false
        val want = hmacSha256(keySig, canonical.toByteArray(UTF_8))
        return MessageDigest.isEqual(want, got)
    }

    private fun hmacSha256(key: ByteArray, data: ByteArray): ByteArray {
        val mac = Mac.getInstance(HMAC_SHA256)
        mac.init(SecretKeySpec(key, HMAC_SHA256))
        return mac.doFinal(data)
    }

    private fun ByteArray.toLowerHex(): String = buildString(size * 2) {
        for (byte in this@toLowerHex) {
            val value = byte.toInt() and 0xff
            append("0123456789abcdef"[value ushr 4])
            append("0123456789abcdef"[value and 0x0f])
        }
    }

    private fun requireKey(key: ByteArray) {
        require(key.size == KEY_BYTES) { "key must be $KEY_BYTES bytes" }
    }
}
