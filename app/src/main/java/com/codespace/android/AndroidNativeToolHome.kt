package com.codespace.android

import android.content.Context
import java.io.File
import java.security.MessageDigest

/** App-private shared location for CodeSpace-managed command helpers, caches and tool metadata. */
object AndroidNativeToolHome {
    data class Paths(val home: File, val bin: File, val apkBuilder: File, val node: File, val npm: File, val npx: File)

    private fun installSymlink(bin: File, name: String, target: File): File {
        val link = File(bin, name)
        require(!java.nio.file.Files.isSymbolicLink(link.toPath()) || link.canonicalFile == target.canonicalFile) {
            "$name helper symlink points to an unexpected target"
        }
        if (link.exists() || java.nio.file.Files.isSymbolicLink(link.toPath())) {
            require(link.delete()) { "Could not replace $name helper" }
        }
        java.nio.file.Files.createSymbolicLink(link.toPath(), target.toPath())
        return link
    }

    private fun installScript(bin: File, name: String, script: String): File {
        val target = File(bin, name)
        require(!java.nio.file.Files.isSymbolicLink(target.toPath())) { "$name helper cannot be a symbolic link" }
        val bytes = script.toByteArray(Charsets.UTF_8)
        val current = if (target.isFile && target.length() <= 64L * 1024L) target.readBytes() else ByteArray(0)
        if (!current.contentEquals(bytes)) {
            val temp = File(bin, name + ".tmp")
            temp.writeBytes(bytes)
            if (target.exists() && !target.delete()) { temp.delete(); throw IllegalStateException("Could not replace $name helper") }
            if (!temp.renameTo(target)) { temp.delete(); throw IllegalStateException("Could not install $name helper") }
        }
        target.setReadable(true, true)
        target.setWritable(true, true)
        target.setExecutable(true, true)
        return target
    }

    @Synchronized
    fun ensure(context: Context): Paths {
        val home = File(context.filesDir, "tools")
        require(!java.nio.file.Files.isSymbolicLink(home.toPath())) { "CodeSpace native tools directory cannot be a symbolic link" }
        if (!home.exists()) require(home.mkdirs()) { "Could not create CodeSpace native tools directory" }
        require(home.isDirectory) { "CodeSpace native tools path is not a directory" }

        val bin = File(home, "bin")
        require(!java.nio.file.Files.isSymbolicLink(bin.toPath())) { "CodeSpace native tools bin directory cannot be a symbolic link" }
        if (!bin.exists()) require(bin.mkdirs()) { "Could not create CodeSpace native tools bin directory" }
        require(bin.isDirectory) { "CodeSpace native tools bin path is not a directory" }

        val builder = File(bin, "codespace-apk-build")
        require(!java.nio.file.Files.isSymbolicLink(builder.toPath())) { "APK build helper cannot be a symbolic link" }
        val source = context.assets.open("codespace-tools/bin/codespace-apk-build").use { input ->
            val bytes = input.readBytes()
            require(bytes.size in 1..64 * 1024) { "Bundled APK build helper has an invalid size" }
            bytes
        }
        val expected = MessageDigest.getInstance("SHA-256").digest(source)
        val current = if (builder.isFile && builder.length() <= 64L * 1024L) builder.readBytes() else ByteArray(0)
        val actual = MessageDigest.getInstance("SHA-256").digest(current)
        if (!MessageDigest.isEqual(expected, actual)) {
            val temp = File(bin, builder.name + ".tmp")
            temp.writeBytes(source)
            if (builder.exists() && !builder.delete()) { temp.delete(); throw IllegalStateException("Could not replace APK build helper") }
            if (!temp.renameTo(builder)) { temp.delete(); throw IllegalStateException("Could not install APK build helper") }
        }
        builder.setReadable(true, true)
        builder.setWritable(true, true)
        builder.setExecutable(true, true)

        // Android refuses direct exec of app-private shell scripts. Symlink the packaged
        // ELF runner instead; it handles the npm/npx names itself and exits with a clear error.
        val runner = File(context.applicationInfo.nativeLibraryDir, "libcodespace-node-runner.so")
        require(runner.isFile && runner.canExecute()) { "Node runner is unavailable in this APK" }
        val node = installSymlink(bin, "node", runner)
        val npm = installSymlink(bin, "npm", runner)
        val npx = installSymlink(bin, "npx", runner)
        return Paths(home, bin, builder, node, npm, npx)
    }
}
