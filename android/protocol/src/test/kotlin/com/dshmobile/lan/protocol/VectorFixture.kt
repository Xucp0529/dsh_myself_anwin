package com.dshmobile.lan.protocol

import org.json.JSONObject
import java.io.File

/**
 * Loads the upstream protocol-v2 vectors. The file stays where upstream keeps it:
 * dsh-mobile-plugin-app-v0.5.201/test/e2ee-vectors.json.
 *
 * The vector file stores ciphertext and keys as hex, while the wire format uses
 * base64 / base64url. Tests must convert explicitly.
 */
internal object VectorFixture {
    val root: JSONObject by lazy {
        val path = System.getProperty("dsh.e2ee.vectors")
            ?: error("system property dsh.e2ee.vectors is not set")
        val file = File(path)
        require(file.isFile) { "E2EE vector file not found: $path" }
        JSONObject(file.readText(Charsets.UTF_8))
    }

    val inputs: JSONObject get() = root.getJSONObject("inputs")
    val expect: JSONObject get() = root.getJSONObject("expect")
}

internal fun hex(bytes: ByteArray): String = buildString(bytes.size * 2) {
    for (byte in bytes) {
        val value = byte.toInt() and 0xff
        append("0123456789abcdef"[value ushr 4])
        append("0123456789abcdef"[value and 0x0f])
    }
}

internal fun unhex(text: String): ByteArray {
    require(text.length % 2 == 0) { "hex text must have an even length" }
    return ByteArray(text.length / 2) { index ->
        text.substring(index * 2, index * 2 + 2).toInt(16).toByte()
    }
}
