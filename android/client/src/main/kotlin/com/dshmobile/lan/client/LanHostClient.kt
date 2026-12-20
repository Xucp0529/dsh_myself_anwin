package com.dshmobile.lan.client

import com.dshmobile.lan.protocol.DshEncoding
import com.dshmobile.lan.protocol.ProtocolV2
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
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

    fun status(session: DshSession): HostStatus {
        val root = guarded(session, "GET", "$API_BASE/status")
        if (root.boolField("ok") != true) throw DshProtocolException("状态响应失败")
        val instanceId = root.stringField("instanceId")?.takeIf { it.isNotBlank() }
            ?: throw DshProtocolException("状态响应缺少 instanceId")
        if (instanceId != session.instanceId) {
            throw DshProtocolException("状态响应不属于当前会话的宿主实例")
        }
        val mode = root.stringField("mode")
        if (mode != "lan-only") throw DshProtocolException("宿主状态不是 lan-only")
        return HostStatus(
            implementation = root.stringField("implementation")
                ?: throw DshProtocolException("状态响应缺少 implementation"),
            version = root.stringField("version")
                ?: throw DshProtocolException("状态响应缺少 version"),
            instanceId = instanceId,
            name = root.stringField("name")
                ?: throw DshProtocolException("状态响应缺少 name"),
            mode = mode,
            serverTime = root.longField("serverTime")
                ?: throw DshProtocolException("状态响应缺少 serverTime"),
            credentialExpiresAt = root.longField("credentialExpiresAt")
                ?: throw DshProtocolException("状态响应缺少 credentialExpiresAt"),
        )
    }

    fun revoke(session: DshSession): Boolean {
        val root = guarded(
            session,
            "POST",
            "$API_BASE/device-credential/revoke",
            buildJsonObject {},
        )
        if (root.boolField("ok") != true) throw DshProtocolException("吊销响应失败")
        return root.boolField("revoked")
            ?: throw DshProtocolException("吊销响应缺少 revoked")
    }

    fun ping(session: DshSession, payload: JsonElement = JsonNull): JsonObject {
        val reply = guarded(
            session,
            "POST",
            "$API_BASE/ping",
            if (payload is JsonNull) null else payload,
        )
        if (reply.boolField("ok") != true || reply.boolField("pong") != true) {
            throw DshProtocolException("ping 响应无效")
        }
        return reply
    }

    /**
     * Builds a signed protocol v2 request and opens the encrypted response.
     * A null payload means no body; callers that need an encrypted empty object
     * must pass `buildJsonObject {}`.
     */
    private fun guarded(
        session: DshSession,
        method: String,
        path: String,
        payload: JsonElement? = null,
    ): JsonObject {
        val verb = method.uppercase()
        require(verb == method) { "HTTP method must be uppercase" }
        require(path.startsWith("$API_BASE/")) { "unexpected guarded path" }
        val keys = ProtocolV2.deriveSessionKeys(
            DshEncoding.decodeBase64Url(session.identity.deviceKey),
        )
        val ts = clock() + session.clockOffsetMs
        val requestNonce = DshEncoding.base64Url(
            ByteArray(ProtocolV2.NONCE_BYTES).also(random::nextBytes),
        )
        val body: ByteArray? = if (verb == "GET") {
            null
        } else if (payload == null) {
            null
        } else {
            val plain = jsonText(payload).toByteArray(Charsets.UTF_8)
            val sealed = ProtocolV2.seal(keys.up, plain, ProtocolV2.upAad(verb, path))
            jsonText(
                buildJsonObject {
                    put("v", 2)
                    put("c", DshEncoding.base64(sealed))
                },
            ).toByteArray(Charsets.UTF_8)
        }
        val bodyBytes = body ?: ByteArray(0)
        val headers = mutableMapOf(
            "Accept" to "application/json",
            "X-Dsh-Proto" to "2",
            "X-Dsh-Key-Id" to session.identity.keyId,
            "X-Dsh-Device-Credential" to session.token,
            "X-Dsh-Ts" to ts.toString(),
            "X-Dsh-Nonce" to requestNonce,
        )
        if (body != null) headers["Content-Type"] = "application/json"
        headers["X-Dsh-Sig"] = ProtocolV2.sign(
            keys.sig,
            ProtocolV2.canonicalString(verb, path, "", ts, requestNonce, bodyBytes),
        )

        val response = transport.execute(verb, session.baseUrl + path, headers, body)
        if (response.status !in 200..299) throw apiError(response)
        val root = parseJsonObject(response.body)
            ?: throw DshProtocolException("受保护响应不是 JSON 对象")
        if (root.intField("v") != 2) throw DshProtocolException("受保护响应不是 v2 信封")
        val responseNonce = root.stringField("n")
            ?: throw DshProtocolException("受保护响应缺少 n")
        val cipherText = root.stringField("c")
            ?: throw DshProtocolException("受保护响应缺少 c")
        val plaintext = try {
            val nonce = DshEncoding.decodeBase64Url(responseNonce)
            if (nonce.size != ProtocolV2.NONCE_BYTES) {
                throw IllegalArgumentException("response nonce must be 12 bytes")
            }
            val sealed = nonce + DshEncoding.decodeBase64(cipherText)
            ProtocolV2.open(
                keys.down,
                sealed,
                ProtocolV2.downAad(verb, path, ts, requestNonce),
            )
        } catch (error: Exception) {
            throw DshProtocolException("无法解密受保护响应", error)
        }
        return parseJsonObject(plaintext)
            ?: throw DshProtocolException("受保护响应明文不是 JSON 对象")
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
