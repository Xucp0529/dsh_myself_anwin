package com.dshmobile.lan.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class VectorFixtureTest {
    @Test
    fun `fixture is protocol v2 and points at the upstream instance`() {
        assertEquals(2, VectorFixture.root.getInt("proto"))
        assertEquals("a1b2c3d4", VectorFixture.inputs.getString("instanceId"))
        assertEquals(64, VectorFixture.expect.getString("keyUp").length)
        assertTrue(hex(unhex("00ff7f")).startsWith("00ff7f"))
    }
}
