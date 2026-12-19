package com.dshmobile.lan.protocol

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class KeyDerivationTest {
    private val inputs = VectorFixture.inputs
    private val expect = VectorFixture.expect

    @Test
    fun `pair key matches the upstream vector`() {
        val ticket = unhex(inputs.getString("ticket"))
        val key = ProtocolV2.derivePairKey(ticket, inputs.getString("instanceId"))
        assertEquals(expect.getString("pairKey"), hex(key))
    }

    @Test
    fun `session keys match the upstream vector and are domain separated`() {
        val deviceKey = unhex(inputs.getString("deviceKey"))
        val keys = ProtocolV2.deriveSessionKeys(deviceKey)

        assertEquals(expect.getString("keyUp"), hex(keys.up))
        assertEquals(expect.getString("keyDown"), hex(keys.down))
        assertEquals(expect.getString("keySig"), hex(keys.sig))
        assertEquals(false, keys.up.contentEquals(keys.down))
    }

    @Test
    fun `base64url is unpadded and round trips binary`() {
        val bodyNonce = ByteArray(12) { 0x44 }
        assertEquals("RERERERERERERERE", DshEncoding.base64Url(bodyNonce))
        assertArrayEquals(bodyNonce, DshEncoding.decodeBase64Url("RERERERERERERERE"))

        for (size in listOf(0, 1, 2, 3, 31, 32, 33, 255)) {
            val data = ByteArray(size) { it.toByte() }
            assertArrayEquals(data, DshEncoding.decodeBase64Url(DshEncoding.base64Url(data)))
        }
    }

    @Test
    fun `standard base64 round trips binary including padding`() {
        assertEquals("RERERERERERERERE", DshEncoding.base64(ByteArray(12) { 0x44 }))
        assertEquals("Zg==", DshEncoding.base64(byteArrayOf(0x66)))
        for (size in listOf(0, 1, 2, 3, 31, 32, 33, 255)) {
            val data = ByteArray(size) { it.toByte() }
            assertArrayEquals(data, DshEncoding.decodeBase64(DshEncoding.base64(data)))
        }
    }

    @Test
    fun `malformed encodings and wrong key lengths are rejected`() {
        assertThrows(IllegalArgumentException::class.java) { DshEncoding.decodeBase64Url("!!") }
        assertThrows(IllegalArgumentException::class.java) { DshEncoding.decodeBase64("AA*A") }
        assertThrows(IllegalArgumentException::class.java) { ProtocolV2.derivePairKey(ByteArray(31), "a1b2c3d4") }
        assertThrows(IllegalArgumentException::class.java) { ProtocolV2.deriveSessionKeys(ByteArray(31)) }
        assertThrows(IllegalArgumentException::class.java) { ProtocolV2.deriveSessionKeys(ByteArray(33)) }
    }
}
