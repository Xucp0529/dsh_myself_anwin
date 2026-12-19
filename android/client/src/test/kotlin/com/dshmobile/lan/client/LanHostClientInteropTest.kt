package com.dshmobile.lan.client

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import com.dshmobile.lan.protocol.DshEncoding
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlin.math.abs

class LanHostClientInteropTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private lateinit var host: NodeHostFixture

    @Before
    fun startHost() {
        host = NodeHostFixture(temporary.newFolder("host-data").toPath())
        host.start()
    }

    @After
    fun stopHost() {
        if (::host.isInitialized) host.close()
    }

    @Test
    fun `public health is reachable over loopback and identifies the LAN host`() {
        val pairing = PairingPayload.parse(host.pairingJson)

        val health = LanHostClient().health(pairing.urls.first())

        assertEquals(pairing.instanceId, health.instanceId)
        assertEquals("1", health.apiVersion)
        assertEquals("dsh-lan-host", health.implementation)
    }

    @Test
    fun `pairing returns a session for the tested device without exposing its secrets`() {
        val pairing = PairingPayload.parse(host.pairingJson)
        val identity = DeviceIdentity.generate()
        val device = DeviceInfo(
            deviceId = "test-device-0001",
            name = "Xiaomi 15",
            platform = "android",
            model = "24129PN74C",
            osVersion = "HyperOS 2",
            appVersion = "0.1.0",
        )

        val session = LanHostClient().pair(pairing, identity, device)

        assertEquals(pairing.urls.first(), session.baseUrl)
        assertEquals(pairing.name, session.hostName)
        assertEquals(pairing.instanceId, session.instanceId)
        assertEquals(pairing.urls, session.urls)
        assertEquals(identity, session.identity)
        assertEquals("test-device-0001", session.deviceId)
        assertTrue(session.token.startsWith("${pairing.instanceId}."))
        assertTrue(session.expiresAt > System.currentTimeMillis())
        assertTrue(abs(session.clockOffsetMs) < 5_000)
        val description = session.toString()
        assertFalse(description.contains(session.token))
        assertFalse(description.contains(session.identity.deviceKey))
    }

    @Test
    fun `a wrong ticket is rejected and leaves the real ticket usable once`() {
        val pairing = PairingPayload.parse(host.pairingJson)
        val wrongTicket = DshEncoding.base64Url(ByteArray(32) { 0x5a })
        assertNotEquals(pairing.ticket, wrongTicket)

        val error = assertThrows(DshApiException::class.java) {
            LanHostClient().pair(pairing.copy(ticket = wrongTicket), DeviceIdentity.generate())
        }

        assertEquals(401, error.status)
        assertEquals("配对码错误", error.message)
        val session = LanHostClient().pair(pairing, DeviceIdentity.generate())
        assertTrue(session.token.startsWith("${pairing.instanceId}."))
    }

    @Test
    fun `protected status is decrypted with the paired session keys`() {
        val client = LanHostClient()
        val pairing = PairingPayload.parse(host.pairingJson)
        val session = client.pair(pairing, DeviceIdentity.generate())

        val status = client.status(session)

        assertEquals("dsh-lan-host", status.implementation)
        assertEquals(session.instanceId, status.instanceId)
        assertEquals(pairing.name, status.name)
        assertEquals("lan-only", status.mode)
        assertEquals(session.expiresAt, status.credentialExpiresAt)
        assertTrue(abs(status.serverTime - System.currentTimeMillis()) < 10_000)
    }

    @Test
    fun `revoking a session makes subsequent status return device-revoked`() {
        val client = LanHostClient()
        val session = client.pair(
            PairingPayload.parse(host.pairingJson),
            DeviceIdentity.generate(),
        )
        assertTrue(client.status(session).instanceId == session.instanceId)

        assertTrue(client.revoke(session))

        val error = assertThrows(DshApiException::class.java) { client.status(session) }
        assertEquals(401, error.status)
        assertEquals("device-revoked", error.code)
    }

    @Test
    fun `ping encrypts a JSON body and accepts the same session twice`() {
        val client = LanHostClient()
        val session = client.pair(
            PairingPayload.parse(host.pairingJson),
            DeviceIdentity.generate(),
        )
        val payload = buildJsonObject {
            put("文本", "你好，局域网")
            put("n", 7)
            putJsonArray("items") {
                add(JsonPrimitive("a"))
                add(JsonPrimitive(2))
            }
        }

        val first = client.ping(session, payload)
        val second = client.ping(session, payload)

        assertEquals(true, first.getValue("pong").jsonPrimitive.content.toBooleanStrict())
        assertEquals(payload, first.getValue("echo"))
        assertEquals(first, second)
    }

    @Test
    fun `ping without a payload sends no body and echoes JSON null`() {
        val client = LanHostClient()
        val session = client.pair(
            PairingPayload.parse(host.pairingJson),
            DeviceIdentity.generate(),
        )

        val reply = client.ping(session)

        assertEquals(true, reply.getValue("pong").jsonPrimitive.content.toBooleanStrict())
        assertEquals(JsonNull, reply["echo"])
    }
}
