package com.dshmobile.lan.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SignatureTest {
    private val inputs = VectorFixture.inputs
    private val expect = VectorFixture.expect
    private val keys = ProtocolV2.deriveSessionKeys(unhex(inputs.getString("deviceKey")))
    private val nonce = DshEncoding.base64Url(unhex(inputs.getString("bodyNonce")))
    private val upSealed = unhex(expect.getString("upSealed"))

    /** The exact on-the-wire JSON envelope the generator signed. */
    private val bodyBytes: ByteArray =
        "{\"v\":2,\"c\":\"${DshEncoding.base64(upSealed)}\"}".toByteArray(Charsets.UTF_8)

    private fun vectorCanonical(method: String = inputs.getString("requestMethod")): String =
        ProtocolV2.canonicalString(
            method = method,
            path = inputs.getString("requestPath"),
            query = inputs.getString("requestQuery"),
            ts = inputs.getLong("requestTs"),
            nonce = nonce,
            bodyBytes = bodyBytes,
        )

    @Test
    fun `canonical string matches the vector for the ciphertext envelope`() {
        assertEquals(expect.getString("canonical"), vectorCanonical())
    }

    @Test
    fun `signature matches the vector and verifies`() {
        val canonical = expect.getString("canonical")
        val signature = ProtocolV2.sign(keys.sig, canonical)

        assertEquals(expect.getString("signature"), signature)
        assertTrue(ProtocolV2.verifySignature(keys.sig, canonical, signature))
        assertTrue(ProtocolV2.verifySignature(keys.sig, canonical, expect.getString("signature")))
    }

    @Test
    fun `method is uppercased and blank method defaults to GET`() {
        assertEquals(expect.getString("canonical"), vectorCanonical("post"))
        val blankMethod = ProtocolV2.canonicalString("   ", "/api/mobile/v1/health", "", 1L, "n", ByteArray(0))
        assertTrue(blankMethod.startsWith("v2\nGET\n/api/mobile/v1/health\n\n1\nn\n"))
    }

    @Test
    fun `empty query and empty body keep their canonical positions`() {
        val canonical = ProtocolV2.canonicalString("GET", "/api/mobile/v1/health", "", 0L, "n", ByteArray(0))
        assertEquals(
            "v2\nGET\n/api/mobile/v1/health\n\n0\nn\n" +
                "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            canonical,
        )
    }

    @Test
    fun `query is bound in the exact order sent without sorting or normalization`() {
        val first = ProtocolV2.canonicalString("GET", "/api/mobile/v1/sessions", "?b=2&a=1", 1L, "n", ByteArray(0))
        val second = ProtocolV2.canonicalString("GET", "/api/mobile/v1/sessions", "?a=1&b=2", 1L, "n", ByteArray(0))

        assertTrue(first.contains("\n?b=2&a=1\n"))
        assertNotEquals(first, second)
    }

    @Test
    fun `verification rejects tampering wrong key and malformed or wrong length signatures`() {
        val canonical = expect.getString("canonical")
        val signature = expect.getString("signature")
        val otherKeySignature = ProtocolV2.sign(keys.up, canonical)

        assertFalse(ProtocolV2.verifySignature(keys.sig, canonical + "x", signature))
        assertFalse(ProtocolV2.verifySignature(keys.up, canonical, signature))
        assertFalse(ProtocolV2.verifySignature(keys.sig, canonical, otherKeySignature))
        assertFalse(ProtocolV2.verifySignature(keys.sig, canonical, "!!"))
        assertFalse(ProtocolV2.verifySignature(keys.sig, canonical, DshEncoding.base64Url(ByteArray(31) { 0x11 })))
        assertFalse(ProtocolV2.verifySignature(keys.sig, canonical, DshEncoding.base64Url(ByteArray(33) { 0x11 })))
        assertFalse(ProtocolV2.verifySignature(keys.sig, canonical, ""))
    }

    @Test
    fun `signing requires a 32 byte sig key`() {
        assertThrows(IllegalArgumentException::class.java) {
            ProtocolV2.sign(ByteArray(31), expect.getString("canonical"))
        }
    }
}
