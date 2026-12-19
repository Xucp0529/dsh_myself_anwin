package com.dshmobile.lan.client

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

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
}
