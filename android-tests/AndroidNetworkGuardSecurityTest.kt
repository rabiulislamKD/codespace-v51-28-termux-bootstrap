package com.codespace.android

import java.net.InetAddress

/**
 * JVM behavior regression checks for the production AndroidNetworkGuard address classifier.
 * Run with:
 *   kotlinc app/src/main/java/com/codespace/android/AndroidNetworkGuard.kt \
 *     android-tests/AndroidNetworkGuardSecurityTest.kt -include-runtime -d /tmp/network-guard-test.jar
 *   java -jar /tmp/network-guard-test.jar
 */
fun main() {
    val cases = listOf(
        "8.8.8.8" to true,
        "10.0.0.1" to false,
        "100.64.0.1" to false,
        "192.0.2.1" to false,
        "::ffff:127.0.0.1" to false,
        "64:ff9b::7f00:1" to false,       // NAT64: translated 127.0.0.1
        "64:ff9b:1::7f00:1" to false,     // Local-use NAT64: translated 127.0.0.1
        "2002:7f00:1::1" to false,        // 6to4: embeds 127.0.0.1
        "2001:2::1" to false,             // IPv6 benchmarking special-purpose range
        "2001:db8::1" to false,           // IPv6 documentation range
        "3fff::1" to false,               // IPv6 documentation range
        "fc00::1" to false,               // IPv6 unique-local
        "fe80::1" to false,               // IPv6 link-local
        "2606:4700:4700::1111" to true
    )
    cases.forEach { (raw, expected) ->
        val actual = AndroidNetworkGuard.isPublicAddress(InetAddress.getByName(raw))
        check(actual == expected) { "$raw expected public=$expected but got public=$actual" }
    }
    println("AndroidNetworkGuard security behavior: ${cases.size}/${cases.size} passed")
}
