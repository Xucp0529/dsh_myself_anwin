package com.dshmobile.lan.client

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ProxySelector
import java.net.SocketAddress
import java.net.URI
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

class JvmHttpTransportTest {
    private val servers = mutableListOf<HttpServer>()

    @After
    fun stopServers() {
        for (server in servers) server.stop(0)
    }

    private fun server(handler: (HttpExchange) -> Unit): HttpServer {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { exchange ->
            try {
                handler(exchange)
            } finally {
                exchange.close()
            }
        }
        server.start()
        servers += server
        return server
    }

    private fun respond(exchange: HttpExchange, status: Int, body: String) {
        val bytes = body.toByteArray(Charsets.UTF_8)
        exchange.sendResponseHeaders(status, bytes.size.toLong())
        exchange.responseBody.use { it.write(bytes) }
    }

    private fun baseUrl(server: HttpServer): String = "http://127.0.0.1:${server.address.port}"

    @Test
    fun `does not follow redirects or forward credential headers to another host`() {
        val targetRequests = AtomicInteger()
        val target = server { exchange ->
            targetRequests.incrementAndGet()
            respond(exchange, 200, "target")
        }
        val origin = server { exchange ->
            exchange.responseHeaders.add("Location", "${baseUrl(target)}/stolen")
            exchange.sendResponseHeaders(302, -1)
        }

        val response = JvmHttpTransport(connectTimeoutMs = 2_000, readTimeoutMs = 2_000).execute(
            "GET",
            "${baseUrl(origin)}/start",
            mapOf("X-Dsh-Device-Credential" to "must-not-leave-origin"),
            null,
        )

        assertEquals(302, response.status)
        assertEquals(0, targetRequests.get())
    }

    @Test
    fun `ignores the platform proxy selector and connects directly to the LAN origin`() {
        val originHits = AtomicInteger()
        val proxyHits = AtomicInteger()
        val origin = server { exchange ->
            originHits.incrementAndGet()
            respond(exchange, 200, "direct")
        }
        val proxy = server { exchange ->
            proxyHits.incrementAndGet()
            respond(exchange, 200, "via-proxy")
        }
        val selected = CopyOnWriteArrayList<URI>()
        val original = ProxySelector.getDefault()
        try {
            ProxySelector.setDefault(object : ProxySelector() {
                override fun select(uri: URI?): MutableList<Proxy> {
                    if (uri != null) selected += uri
                    return mutableListOf(
                        Proxy(
                            Proxy.Type.HTTP,
                            InetSocketAddress("127.0.0.1", proxy.address.port),
                        ),
                    )
                }

                override fun connectFailed(uri: URI?, sa: SocketAddress?, ioe: IOException?) = Unit
            })

            val response = JvmHttpTransport(connectTimeoutMs = 2_000, readTimeoutMs = 2_000).execute(
                "GET",
                "${baseUrl(origin)}/ok",
                emptyMap(),
                null,
            )

            assertEquals(200, response.status)
            assertEquals("direct", response.body.toString(Charsets.UTF_8))
            assertEquals(1, originHits.get())
            assertEquals(0, proxyHits.get())
            assertTrue(selected.isEmpty())
        } finally {
            ProxySelector.setDefault(original)
        }
    }
}
