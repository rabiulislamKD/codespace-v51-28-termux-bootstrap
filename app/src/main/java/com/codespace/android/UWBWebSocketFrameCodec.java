package com.codespace.android;

import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;

/** Strict decoder for one unfragmented client-to-server WebSocket frame. */
final class UWBWebSocketFrameCodec {
    static final int MAX_PAYLOAD_BYTES = 256 * 1024;

    static final class Frame {
        final int opcode;
        final byte[] payload;
        Frame(int opcode, byte[] payload) { this.opcode = opcode; this.payload = payload; }
    }

    /** Returns null for an incomplete frame; malformed or oversized frames throw. */
    static Frame decode(ByteBuffer input) {
        if (input.remaining() < 2) return null;
        input.mark();
        int first = input.get() & 0xff;
        int second = input.get() & 0xff;
        boolean fin = (first & 0x80) != 0;
        int rsv = first & 0x70;
        int opcode = first & 0x0f;
        boolean masked = (second & 0x80) != 0;
        long length = second & 0x7f;

        if (!fin || rsv != 0 || !masked) throw new IllegalArgumentException("Invalid client WebSocket frame flags");
        if (opcode != 0x1 && opcode != 0x2 && opcode != 0x8 && opcode != 0x9 && opcode != 0xA)
            throw new IllegalArgumentException("Unsupported WebSocket opcode");

        if (length == 126) {
            if (input.remaining() < 2) { input.reset(); return null; }
            length = input.getShort() & 0xffff;
            if (length < 126) throw new IllegalArgumentException("Non-canonical WebSocket length");
        } else if (length == 127) {
            if (input.remaining() < 8) { input.reset(); return null; }
            long extended = input.getLong();
            if (extended < 0 || extended <= 0xffffL) throw new IllegalArgumentException("Invalid WebSocket length");
            length = extended;
        }

        boolean control = (opcode & 0x8) != 0;
        if (control && length > 125) throw new IllegalArgumentException("Oversized WebSocket control frame");
        if (length > MAX_PAYLOAD_BYTES) throw new IllegalArgumentException("WebSocket frame exceeds limit");
        if (input.remaining() < 4) { input.reset(); return null; }
        byte[] mask = new byte[4];
        input.get(mask);
        if (input.remaining() < length) { input.reset(); return null; }

        byte[] payload = new byte[(int) length];
        input.get(payload);
        for (int i = 0; i < payload.length; i++) payload[i] = (byte) (payload[i] ^ mask[i & 3]);
        if (opcode == 0x8) {
            if (payload.length == 1) throw new IllegalArgumentException("Invalid WebSocket close payload");
            if (payload.length >= 2) {
                int code = ((payload[0] & 0xff) << 8) | (payload[1] & 0xff);
                if (code < 1000 || code >= 5000 || code == 1004 || code == 1005 || code == 1006 || code == 1015 ||
                    (code >= 1016 && code < 3000)) throw new IllegalArgumentException("Invalid WebSocket close code");
                validateUtf8(payload, 2, payload.length - 2);
            }
        } else if (opcode == 0x1) {
            validateUtf8(payload, 0, payload.length);
        }
        return new Frame(opcode, payload);
    }

    private static void validateUtf8(byte[] bytes, int offset, int length) {
        try {
            StandardCharsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(bytes, offset, length));
        } catch (CharacterCodingException invalidUtf8) {
            throw new IllegalArgumentException("Invalid UTF-8 WebSocket payload", invalidUtf8);
        }
    }

    private UWBWebSocketFrameCodec() {}
}
