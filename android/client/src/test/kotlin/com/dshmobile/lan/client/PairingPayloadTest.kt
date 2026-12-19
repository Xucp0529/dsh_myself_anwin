package com.dshmobile.lan.client

import com.dshmobile.lan.protocol.DshEncoding
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class PairingPayloadTest {
    private val ticket = DshEncoding.base64Url(ByteArray(32) { 7 })

    private fun hostJson(
        type: String = "dsh-lan-host",
        ticketValue: String = ticket,
        url: String = "http://192.168.0.101:51887/",
    ): String = """
        {"v":1,"type":"$type","name":"书房电脑","instanceId":"a1b2c3d4",
         "ticket":"$ticketValue","urls":["$url"],"address":"192.168.0.101","port":51887}
    """.trimIndent()

    @Test
    fun `parses the host pairing payload and normalizes its root URL`() {
        val payload = PairingPayload.parse(hostJson())

        assertEquals(1, payload.version)
        assertEquals("dsh-lan-host", payload.type)
        assertEquals("书房电脑", payload.name)
        assertEquals("a1b2c3d4", payload.instanceId)
        assertEquals(ticket, payload.ticket)
        assertEquals(listOf("http://192.168.0.101:51887"), payload.urls)
    }

    @Test
    fun `rejects a payload that is not from this LAN host implementation`() {
        assertThrows(IllegalArgumentException::class.java) {
            PairingPayload.parse(hostJson(type = "official-plugin"))
        }
    }

    @Test
    fun `rejects non-http and non-root pairing URLs`() {
        assertThrows(IllegalArgumentException::class.java) {
            PairingPayload.parse(hostJson(url = "https://192.168.0.101:51887"))
        }
        assertThrows(IllegalArgumentException::class.java) {
            PairingPayload.parse(hostJson(url = "http://192.168.0.101:51887/somewhere"))
        }
    }

    @Test
    fun `rejects a malformed one-time ticket`() {
        assertThrows(IllegalArgumentException::class.java) {
            PairingPayload.parse(hostJson(ticketValue = "!".repeat(43)))
        }
    }
}
