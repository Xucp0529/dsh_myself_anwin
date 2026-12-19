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
        for (url in listOf(
            "http://192.168.0.101:51887/somewhere",
            "http://user@192.168.0.101:51887",
            "http://192.168.0.101:51887?x=1",
            "http://192.168.0.101:51887#x",
        )) {
            assertThrows(IllegalArgumentException::class.java) {
                PairingPayload.parse(hostJson(url = url))
            }
        }
    }

    @Test
    fun `rejects public, link-local, CGNAT and hostname pairing URLs`() {
        for (url in listOf(
            "http://example.com:51887",
            "http://localhost:51887",
            "http://8.8.8.8:51887",
            "http://0.0.0.0:51887",
            "http://169.254.169.254:51887",
            "http://100.64.0.1:51887",
            "http://172.32.0.1:51887",
            "http://192.168.0.101.nip.io:51887",
        )) {
            assertThrows("should reject $url", IllegalArgumentException::class.java) {
                PairingPayload.parse(hostJson(url = url))
            }
        }
    }

    @Test
    fun `accepts only RFC1918 IPv4 and loopback roots`() {
        for (url in listOf(
            "http://10.0.0.1:51887",
            "http://172.16.0.1:51887",
            "http://172.31.255.255:51887",
            "http://192.168.0.101:51887",
            "http://127.0.0.1:51887",
        )) {
            assertEquals(
                url.removeSuffix("/"),
                PairingPayload.parse(hostJson(url = url)).urls.single(),
            )
        }
    }

    @Test
    fun `rejects a malformed one-time ticket`() {
        assertThrows(IllegalArgumentException::class.java) {
            PairingPayload.parse(hostJson(ticketValue = "!".repeat(43)))
        }
    }
}
