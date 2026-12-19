package com.dshmobile.lan.client

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.BufferedReader
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

internal class NodeHostFixture(private val dataDir: Path) : AutoCloseable {
    private var process: Process? = null
    private var reader: BufferedReader? = null

    lateinit var baseUrl: String
        private set
    lateinit var instanceId: String
        private set
    lateinit var pairingJson: String
        private set

    fun start() {
        val root = Paths.get(
            System.getProperty("dsh.repo.root")
                ?: error("dsh.repo.root is not set; run through Gradle"),
        )
        val helper = root.resolve("host/test/helpers/lan-host-for-test.mjs")
        require(Files.isRegularFile(helper)) { "missing Node host helper: $helper" }
        Files.createDirectories(dataDir)

        val started = ProcessBuilder("node", helper.toString(), dataDir.toString())
            .redirectErrorStream(true)
            .start()
        process = started
        val stream = started.inputStream.bufferedReader(Charsets.UTF_8)
        reader = stream

        val executor = Executors.newSingleThreadExecutor { runnable ->
            Thread(runnable, "node-host-fixture-reader").apply { isDaemon = true }
        }
        try {
            val first = executor.submit<String?> { stream.readLine() }.get(20, TimeUnit.SECONDS)
                ?: error(
                    "Node host exited before becoming ready (exit=${runCatching { started.waitFor() }.getOrNull()})",
                )
            val ready = Json.parseToJsonElement(first).jsonObject
            baseUrl = ready.getValue("baseUrl").jsonPrimitive.content
            instanceId = ready.getValue("instanceId").jsonPrimitive.content
            pairingJson = ready.getValue("pairing").toString()
        } catch (error: Exception) {
            close()
            throw IllegalStateException("Node host fixture did not become ready: $error", error)
        } finally {
            executor.shutdownNow()
        }
    }

    override fun close() {
        val active = process ?: return
        process = null
        runCatching { reader?.close() }
        active.destroy()
        if (!active.waitFor(5, TimeUnit.SECONDS)) {
            active.destroyForcibly()
            active.waitFor(5, TimeUnit.SECONDS)
        }
    }
}
