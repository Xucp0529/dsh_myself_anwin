package com.dshmobile.lan.client

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.security.SecureRandom

class LanHostClient(
    private val transport: HttpTransport = JvmHttpTransport(),
    private val clock: () -> Long = System::currentTimeMillis,
    private val random: SecureRandom = SecureRandom(),
) {
    fun health(baseUrl: String): HostHealth {
        val base = normalizeLanBaseUrl(baseUrl)
        val response = transport.execute(
            method = "GET",
            url = "$base$API_BASE/health",
            headers = mapOf("Accept" to "application/json"),
            body = null,
        )
        if (response.status !in 200..299) throw apiError(response)
        val root = parseJsonObject(response.body)
            ?: throw DshProtocolException("健康检查响应不是 JSON 对象")
        if (root.boolField("ok") != true ||
            root.stringField("service") != "dsh-mobile-plugin" ||
            root.stringField("implementation") != "dsh-lan-host"
        ) {
            throw DshProtocolException("健康检查响应不是 dsh-lan-host")
        }
        return HostHealth(
            instanceId = root.stringField("instanceId")?.takeIf { it.isNotBlank() }
                ?: throw DshProtocolException("健康检查响应缺少 instanceId"),
            apiVersion = root.stringField("apiVersion")?.takeIf { it.isNotBlank() }
                ?: throw DshProtocolException("健康检查响应缺少 apiVersion"),
            implementation = "dsh-lan-host",
        )
    }

    internal fun apiError(response: HttpResult): DshApiException {
        val root = parseJsonObject(response.body)
        val error = root?.get("error")
        val errorObject = error as? JsonObject
        val code = errorObject?.stringField("code") ?: root?.stringField("code")
        val message = errorObject?.stringField("message")
            ?: (error as? JsonPrimitive)?.takeIf { it.isString }?.content
            ?: root?.stringField("message")
            ?: "宿主返回 HTTP ${response.status}"
        val serverTime = errorObject?.longField("serverTime") ?: root?.longField("serverTime")
        return DshApiException(response.status, code, message, serverTime)
    }

    internal fun parseJsonObject(bytes: ByteArray): JsonObject? =
        try {
            Json.parseToJsonElement(bytes.toString(Charsets.UTF_8)) as? JsonObject
        } catch (_: Exception) {
            null
        }

    private companion object {
        const val API_BASE = "/api/mobile/v1"
    }
}
