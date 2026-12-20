package com.dshmobile.lan.client

import com.dshmobile.lan.protocol.DshEncoding
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.net.URI
import java.net.URISyntaxException
import java.security.SecureRandom
import java.util.Locale

private val INSTANCE_ID = Regex("^[0-9a-f]{8}$")
private val TICKET = Regex("^[A-Za-z0-9_-]{43}$")
private val DEVICE_KEY = Regex("^[A-Za-z0-9_-]{43}$")
private val KEY_ID = Regex("^[0-9a-f]{16}$")
private val IPV4_OCTETS = Regex("^(?:0|[1-9][0-9]{0,2})(?:\\.(?:0|[1-9][0-9]{0,2})){3}$")

data class PairingPayload(
    val version: Int,
    val type: String,
    val name: String,
    val instanceId: String,
    val ticket: String,
    val urls: List<String>,
) {
    companion object {
        /** Parses the JSON printed by `host.pairing()` and carried inside the QR code. */
        fun parse(json: String): PairingPayload {
            val root = try {
                Json.parseToJsonElement(json) as? JsonObject
            } catch (error: Exception) {
                throw IllegalArgumentException("配对载荷不是有效 JSON", error)
            } ?: throw IllegalArgumentException("配对载荷必须是 JSON 对象")

            require(root.intField("v") == 1) { "不支持的配对载荷版本" }
            require(root.stringField("type") == "dsh-lan-host") { "不是 dsh-lan-host 的配对二维码" }
            val name = root.stringField("name")?.takeIf { it.isNotBlank() }
                ?: throw IllegalArgumentException("配对载荷缺少电脑名")
            val instanceId = root.stringField("instanceId")?.takeIf { INSTANCE_ID.matches(it) }
                ?: throw IllegalArgumentException("配对载荷的实例号无效")
            val ticket = root.stringField("ticket")?.takeIf { TICKET.matches(it) }
                ?: throw IllegalArgumentException("配对载荷的票据格式无效")
            val ticketBytes = try {
                DshEncoding.decodeBase64Url(ticket)
            } catch (error: IllegalArgumentException) {
                throw IllegalArgumentException("配对载荷的票据不是 base64url", error)
            }
            require(ticketBytes.size == 32) { "配对载荷的票据长度无效" }

            val rawUrls = (root["urls"] as? JsonArray)?.map { element ->
                (element as? JsonPrimitive)?.takeIf { it.isString }?.content
                    ?: throw IllegalArgumentException("配对载荷的地址必须是字符串")
            } ?: throw IllegalArgumentException("配对载荷缺少 urls")
            require(rawUrls.isNotEmpty()) { "配对载荷没有可用的局域网地址" }

            return PairingPayload(
                version = 1,
                type = "dsh-lan-host",
                name = name,
                instanceId = instanceId,
                ticket = ticket,
                urls = rawUrls.map(::normalizeLanBaseUrl),
            )
        }
    }
}

/**
 * Accepts only a direct HTTP origin (no path, query, fragment or credentials).
 * TLS is intentionally absent: this project uses protocol v2 over a trusted LAN.
 */
internal fun normalizeLanBaseUrl(raw: String): String {
    val value = raw.trim()
    require(value.isNotEmpty()) { "局域网宿主地址为空" }
    val uri = try {
        URI(value)
    } catch (error: URISyntaxException) {
        throw IllegalArgumentException("局域网宿主地址无效", error)
    }
    require(uri.scheme?.lowercase(Locale.ROOT) == "http") { "局域网宿主地址必须使用 http://" }
    val host = uri.host
    require(!host.isNullOrBlank()) { "局域网宿主地址缺少主机" }
    require(isPrivateOrLoopbackIpv4(host)) {
        "局域网宿主地址必须指向 RFC1918 私网 IPv4（本机回环仅用于测试）"
    }
    require(uri.rawUserInfo == null) { "局域网宿主地址不能包含用户信息" }
    require(uri.rawQuery == null && uri.rawFragment == null) { "局域网宿主地址不能包含查询或片段" }
    require(uri.rawPath.isNullOrEmpty() || uri.rawPath == "/") { "局域网宿主地址必须是根地址" }
    return "http://${uri.rawAuthority.lowercase(Locale.ROOT)}"
}

/**
 * Host addresses come from the QR payload, so never trust them as public targets.
 * The host advertises only RFC1918 IPv4 literals; loopback keeps JVM interop tests local.
 * Hostnames and IPv6 are deliberately deferred to the discovery phase.
 */
private fun isPrivateOrLoopbackIpv4(host: String): Boolean {
    if (!IPV4_OCTETS.matches(host)) return false
    val octets = host.split('.').map { it.toInt() }
    if (octets.any { it !in 0..255 }) return false
    val (first, second) = octets
    return first == 10 ||
        (first == 172 && second in 16..31) ||
        (first == 192 && second == 168) ||
        first == 127
}

class DshApiException(
    val status: Int,
    val code: String?,
    message: String,
    val serverTime: Long? = null,
) : Exception(message)

class DshProtocolException(message: String, cause: Throwable? = null) : Exception(message, cause)

data class HostHealth(
    val instanceId: String,
    val apiVersion: String,
    val implementation: String,
)

data class HostStatus(
    val implementation: String,
    val version: String,
    val instanceId: String,
    val name: String,
    val mode: String,
    val serverTime: Long,
    val credentialExpiresAt: Long,
)

data class DeviceIdentity(
    val deviceKey: String,
    val keyId: String,
) {
    init {
        require(KEY_ID.matches(keyId)) { "keyId 必须是 16 位小写十六进制" }
        require(DEVICE_KEY.matches(deviceKey)) { "deviceKey 必须是 43 位 base64url" }
        val raw = try {
            DshEncoding.decodeBase64Url(deviceKey)
        } catch (error: IllegalArgumentException) {
            throw IllegalArgumentException("deviceKey 不是有效的 base64url", error)
        }
        require(raw.size == 32) { "deviceKey 必须解码为 32 字节" }
    }

    companion object {
        fun generate(random: SecureRandom = SecureRandom()): DeviceIdentity {
            val key = ByteArray(32).also(random::nextBytes)
            val id = ByteArray(8).also(random::nextBytes)
            return DeviceIdentity(
                deviceKey = DshEncoding.base64Url(key),
                keyId = id.toLowerHex(),
            )
        }
    }
}

data class DeviceInfo(
    val deviceId: String? = null,
    val name: String? = null,
    val platform: String? = "android",
    val model: String? = null,
    val osVersion: String? = null,
    val appVersion: String? = null,
) {
    internal fun toJson(): JsonObject = buildJsonObject {
        deviceId?.let { put("deviceId", it) }
        name?.let { put("name", it) }
        platform?.let { put("platform", it) }
        model?.let { put("model", it) }
        osVersion?.let { put("osVersion", it) }
        appVersion?.let { put("appVersion", it) }
    }
}

data class DshSession(
    val baseUrl: String,
    val hostName: String,
    val instanceId: String,
    val identity: DeviceIdentity,
    val token: String,
    val deviceId: String,
    val expiresAt: Long,
    val hostPlatform: String,
    val clockOffsetMs: Long,
    val urls: List<String>,
) {
    init {
        require(baseUrl == normalizeLanBaseUrl(baseUrl)) { "会话地址必须是规范化的局域网根地址" }
        require(INSTANCE_ID.matches(instanceId)) { "会话实例号无效" }
        require(token.startsWith("$instanceId.")) { "凭据不属于这个宿主实例" }
        require(expiresAt > 0) { "凭据过期时间无效" }
    }

    override fun toString(): String =
        "DshSession(hostName=$hostName, baseUrl=$baseUrl, deviceId=$deviceId, expiresAt=$expiresAt)"
}

private fun ByteArray.toLowerHex(): String = buildString(size * 2) {
    for (byte in this@toLowerHex) {
        val value = byte.toInt() and 0xff
        append("0123456789abcdef"[value ushr 4])
        append("0123456789abcdef"[value and 0x0f])
    }
}

internal fun JsonObject.stringField(name: String): String? {
    val value = this[name] as? JsonPrimitive ?: return null
    return if (value.isString) value.content else null
}

internal fun JsonObject.longField(name: String): Long? {
    val value = this[name] as? JsonPrimitive ?: return null
    if (value.isString) return null
    return value.content.toLongOrNull()
}

internal fun JsonObject.intField(name: String): Int? {
    val value = this[name] as? JsonPrimitive ?: return null
    if (value.isString) return null
    return value.content.toIntOrNull()
}

internal fun JsonObject.boolField(name: String): Boolean? {
    val value = this[name] as? JsonPrimitive ?: return null
    if (value.isString) return null
    return value.content.toBooleanStrictOrNull()
}
