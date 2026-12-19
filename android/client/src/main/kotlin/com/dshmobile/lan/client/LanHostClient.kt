package com.dshmobile.lan.client

import com.dshmobile.lan.protocol.DshEncoding
import com.dshmobile.lan.protocol.ProtocolV2
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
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

    /**
     * Performs one sealed protocol v2 pairing. A non-2xx response is never retried:
     * only the host may rotate its one-time ticket.
     */
    fun pair(
        pairing: PairingPayload,
        identity: DeviceIdentity,
        device: DeviceInfo = DeviceInfo(),
        baseUrl: String = pairing.urls.first(),
    ): DshSession {
        val base = normalizeLanBaseUrl(baseUrl)
        val pairKey = ProtocolV2.derivePairKey(
            DshEncoding.decodeBase64Url(pairing.ticket),
            pairing.instanceId,
        )
        val plain = jsonText(
            buildJsonObject {
                put("deviceKey", identity.deviceKey)
                put("keyId", identity.keyId)
                put("device", device.toJson())
            },
        ).toByteArray(Charsets.UTF_8)
        val sealed = ProtocolV2.seal(pairKey, plain, ProtocolV2.pairAad(pairing.instanceId))
        val body = jsonText(
            buildJsonObject {
                put("instanceId", pairing.instanceId)
                put("sealed", DshEncoding.base64(sealed))
            },
        ).toByteArray(Charsets.UTF_8)

        val response = transport.execute(
            method = "POST",
            url = "$base$API_BASE/pair",
            headers = mapOf(
                "Accept" to "application/json",
                "Content-Type" to "application/json",
            ),
            body = body,
        )
        if (response.status !in 200..299) throw apiError(response)
        val root = parseJsonObject(response.body)
            ?: throw DshProtocolException("配对响应不是 JSON 对象")
        if (root.boolField("ok") != true || root.intField("proto") != 2) {
            throw DshProtocolException("配对响应不是 protocol v2")
        }
        val sealedText = root.stringField("sealed")
            ?: throw DshProtocolException("配对响应缺少 sealed")
        val plaintext = try {
            val sealedResponse = DshEncoding.decodeBase64(sealedText)
            ProtocolV2.open(pairKey, sealedResponse, ProtocolV2.pairAad(pairing.instanceId))
        } catch (error: Exception) {
            throw DshProtocolException("无法解密配对响应", error)
        }
        val payload = parseJsonObject(plaintext)
            ?: throw DshProtocolException("配对响应明文不是 JSON 对象")
        if (payload.boolField("ok") != true ||
            payload.intField("proto") != 2 ||
            payload.stringField("instanceId") != pairing.instanceId
        ) {
            throw DshProtocolException("配对响应与当前宿主不匹配")
        }
        val token = payload.stringField("token")?.takeIf { it.isNotBlank() }
            ?: throw DshProtocolException("配对响应缺少 token")
        val deviceId = payload.stringField("deviceId")?.takeIf { it.isNotBlank() }
            ?: throw DshProtocolException("配对响应缺少 deviceId")
        val expiresAt = payload.longField("credentialExpiresAt")?.takeIf { it > 0 }
            ?: throw DshProtocolException("配对响应缺少 credentialExpiresAt")
        val serverTime = payload.longField("serverTime")
            ?: throw DshProtocolException("配对响应缺少 serverTime")

        val lanUrls = try {
            val values = (payload["lanUrls"] as? JsonArray)?.map { element ->
                (element as? JsonPrimitive)?.takeIf { it.isString }?.content
                    ?: throw IllegalArgumentException("lanUrls 必须是字符串数组")
            } ?: emptyList()
            if (values.isEmpty()) listOf(base) else values.map(::normalizeLanBaseUrl)
        } catch (error: IllegalArgumentException) {
            throw DshProtocolException("配对响应包含不可用的宿主地址", error)
        }
        val session = DshSession(
            baseUrl = base,
            hostName = pairing.name,
            instanceId = pairing.instanceId,
            identity = identity,
            token = token,
            deviceId = deviceId,
            expiresAt = expiresAt,
            hostPlatform = payload.stringField("hostPlatform") ?: "unknown",
            clockOffsetMs = serverTime - clock(),
            urls = lanUrls,
        )
        return session
    }

    private fun jsonText(element: JsonElement): String =
        Json.encodeToString(JsonElement.serializer(), element)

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
