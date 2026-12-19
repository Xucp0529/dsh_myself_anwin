package com.dshmobile.lan.protocol

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Test
import javax.crypto.AEADBadTagException

class AeadTest {
    private val inputs = VectorFixture.inputs
    private val expect = VectorFixture.expect
    private val instanceId = inputs.getString("instanceId")
    private val pairKey = ProtocolV2.derivePairKey(unhex(inputs.getString("ticket")), instanceId)
    private val keys = ProtocolV2.deriveSessionKeys(unhex(inputs.getString("deviceKey")))
    private val method = inputs.getString("requestMethod")
    private val path = inputs.getString("requestPath")
    private val ts = inputs.getLong("requestTs")
    private val requestNonce = DshEncoding.base64Url(unhex(inputs.getString("bodyNonce")))

    @Test
    fun `AAD layout matches the host`() {
        assertEquals("pair|v2|a1b2c3d4", ProtocolV2.pairAad(instanceId))
        assertEquals("v2|up|POST|/api/mobile/v1/session/send", ProtocolV2.upAad("POST", "/api/mobile/v1/session/send"))
        assertEquals(
            "v2|down|POST|/api/mobile/v1/session/send|1761292800123|RERERERERERERERE",
            ProtocolV2.downAad("POST", "/api/mobile/v1/session/send", 1761292800123L, "RERERERERERERERE"),
        )
        assertEquals(
            "v2|down|sse|/api/mobile/v1/session/stream|1761292800123|abc|7",
            ProtocolV2.sseAad("/api/mobile/v1/session/stream", 1761292800123L, "abc", 7L),
        )
        assertEquals(
            "v2|down|file|session/attachment|nonce|2",
            ProtocolV2.fileAad("session/attachment", "nonce", 2L),
        )
        assertEquals("v2|params|1761292800123|RERERERERERERERE", ProtocolV2.paramsAad(1761292800123L, "RERERERERERERERE"))
    }

    @Test
    fun `pair sealed matches the vector byte for byte`() {
        val nonce = unhex(inputs.getString("pairNonce"))
        val plain = inputs.getString("pairPlain").toByteArray(Charsets.UTF_8)
        val sealed = ProtocolV2.sealWithNonce(pairKey, nonce, plain, ProtocolV2.pairAad(instanceId))

        assertEquals(expect.getString("pairSealed"), hex(sealed))
        assertArrayEquals(plain, ProtocolV2.open(pairKey, unhex(expect.getString("pairSealed")), ProtocolV2.pairAad(instanceId)))
    }

    @Test
    fun `request sealed matches the vector byte for byte and opens with UTF-8 plaintext`() {
        val nonce = unhex(inputs.getString("bodyNonce"))
        val plain = inputs.getString("bodyPlain").toByteArray(Charsets.UTF_8)
        val aad = ProtocolV2.upAad(method, path)
        val sealed = ProtocolV2.sealWithNonce(keys.up, nonce, plain, aad)

        assertEquals(expect.getString("upSealed"), hex(sealed))
        assertArrayEquals(plain, ProtocolV2.open(keys.up, unhex(expect.getString("upSealed")), aad))
    }

    @Test
    fun `response sealed matches the vector and binds the requesting nonce`() {
        val nonce = unhex(inputs.getString("downNonce"))
        val plain = inputs.getString("responsePlain").toByteArray(Charsets.UTF_8)
        val aad = ProtocolV2.downAad(method, path, ts, requestNonce)
        val sealed = ProtocolV2.sealWithNonce(keys.down, nonce, plain, aad)

        assertEquals(expect.getString("downSealed"), hex(sealed))
        assertArrayEquals(plain, ProtocolV2.open(keys.down, unhex(expect.getString("downSealed")), aad))
    }

    @Test
    fun `private params sealed matches the vector`() {
        val nonce = unhex(inputs.getString("paramsNonce"))
        val plain = inputs.getString("paramsPlain").toByteArray(Charsets.UTF_8)
        val aad = ProtocolV2.paramsAad(ts, requestNonce)
        val sealed = ProtocolV2.sealWithNonce(keys.up, nonce, plain, aad)

        assertEquals(expect.getString("paramsSealed"), hex(sealed))
        assertArrayEquals(plain, ProtocolV2.open(keys.up, unhex(expect.getString("paramsSealed")), aad))
    }

    @Test
    fun `tampered ciphertext tag or wrong AAD is rejected without plaintext`() {
        val sealed = unhex(expect.getString("upSealed"))
        val aad = ProtocolV2.upAad(method, path)

        val flippedLast = sealed.copyOf()
        flippedLast[flippedLast.lastIndex] = (flippedLast.last().toInt() xor 0x01).toByte()
        assertThrows(AEADBadTagException::class.java) { ProtocolV2.open(keys.up, flippedLast, aad) }

        val flippedBody = sealed.copyOf()
        flippedBody[13] = (flippedBody[13].toInt() xor 0x01).toByte()
        assertThrows(AEADBadTagException::class.java) { ProtocolV2.open(keys.up, flippedBody, aad) }

        assertThrows(AEADBadTagException::class.java) {
            ProtocolV2.open(keys.up, sealed, ProtocolV2.upAad("GET", path))
        }
        assertThrows(AEADBadTagException::class.java) { ProtocolV2.open(keys.down, sealed, aad) }
        assertThrows(AEADBadTagException::class.java) { ProtocolV2.open(keys.up, sealed, "") }
    }

    @Test
    fun `short ciphertext and invalid key or nonce sizes are rejected`() {
        assertThrows(IllegalArgumentException::class.java) {
            ProtocolV2.open(keys.up, ByteArray(ProtocolV2.NONCE_BYTES + ProtocolV2.TAG_BYTES - 1), "")
        }
        assertThrows(IllegalArgumentException::class.java) {
            ProtocolV2.sealWithNonce(ByteArray(31), ByteArray(12), ByteArray(0), "")
        }
        assertThrows(IllegalArgumentException::class.java) {
            ProtocolV2.sealWithNonce(ByteArray(32), ByteArray(11), ByteArray(0), "")
        }
        assertThrows(IllegalArgumentException::class.java) {
            ProtocolV2.open(ByteArray(31), ByteArray(28), "")
        }
    }

    @Test
    fun `auto-nonce seal round trips and embeds a fresh 12 byte nonce`() {
        val aad = ProtocolV2.upAad(method, path)
        val first = ProtocolV2.seal(keys.up, "hello".toByteArray(Charsets.UTF_8), aad)
        val second = ProtocolV2.seal(keys.up, "hello".toByteArray(Charsets.UTF_8), aad)

        assertEquals(ProtocolV2.NONCE_BYTES + 5 + ProtocolV2.TAG_BYTES, first.size)
        assertArrayEquals("hello".toByteArray(Charsets.UTF_8), ProtocolV2.open(keys.up, first, aad))
        assertFalse(first.copyOfRange(0, ProtocolV2.NONCE_BYTES).contentEquals(second.copyOfRange(0, ProtocolV2.NONCE_BYTES)))
    }
}
