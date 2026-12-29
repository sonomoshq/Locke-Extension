// Copyright © 2026 Sonomos, Inc. All rights reserved.
// One request from the extension to the running Locke app, and its answer.
//
// Safari starts this code inside a sandbox, so it cannot reach Locke's own
// sockets or start Locke's native host. It reaches the one place the sandbox
// shares with the app: a Unix socket in their app-group folder. The app listens
// there and passes each connection to its native host unchanged, so the bytes on
// this socket are the browser native-messaging framing: a 32-bit length in the
// Mac's byte order, then that many bytes of JSON. One request, one answer.
//
// Every failure here is an answer that makes the extension hold the request.
// None of them ever lets one through.

import Foundation

struct LockeRelay {
    static let socketName = "ext.sock"
    /// The native host refuses a longer request.
    static let maxRequest = 16 * 1024 * 1024
    /// The native host never sends a longer answer.
    static let maxReply = 1024 * 1024

    let socketPath: String?
    /// Longer than the native host's own 180 s limit, so that its answer wins.
    var timeoutSeconds = 190

    func answer(_ message: Any?) -> [String: Any] {
        guard let request = message as? [String: Any], JSONSerialization.isValidJSONObject(request),
              let body = try? JSONSerialization.data(withJSONObject: request) else {
            return ["type": "error", "code": "bad-request", "message": "the request was not a JSON object"]
        }
        guard body.count <= Self.maxRequest else {
            return failure(request, "request-too-large", "the request is too large to check")
        }
        guard let path = socketPath, let fd = connect(to: path) else {
            return failure(request, "bridge-unreachable", "the Locke app is not running")
        }
        defer { close(fd) }

        var length = UInt32(body.count)
        guard send(fd, Data(bytes: &length, count: 4) + body) else {
            return failure(request, "bridge-dropped", "the Locke app closed the connection")
        }
        do {
            let header = try receive(fd, 4)
            let size = Int(header.withUnsafeBytes { $0.loadUnaligned(as: UInt32.self) })
            guard size > 0, size <= Self.maxReply,
                  let object = try JSONSerialization.jsonObject(with: receive(fd, size)) as? [String: Any] else {
                return failure(request, "bridge-dropped", "the Locke app sent an unreadable answer")
            }
            return object
        } catch POSIXError.EAGAIN {
            return failure(request, "screening-timeout", "the Locke app did not answer in time")
        } catch {
            return failure(request, "bridge-dropped", "the Locke app closed the connection")
        }
    }

    // MARK: failures

    /// Same shapes as the native host: a health check is still answered as one.
    private func failure(_ request: [String: Any], _ code: String, _ text: String) -> [String: Any] {
        if request["type"] as? String == "status" {
            return ["type": "status", "connected": false, "screening": "unavailable", "code": code, "message": text]
        }
        return ["type": "error", "code": code, "message": text]
    }

    // MARK: socket

    private func connect(to path: String) -> Int32? {
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let bytes = Array(path.utf8)
        guard bytes.count < MemoryLayout.size(ofValue: address.sun_path) else { return nil }
        withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: bytes) }

        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { return nil }
        var limit = timeval(tv_sec: timeoutSeconds, tv_usec: 0)
        let limitSize = socklen_t(MemoryLayout<timeval>.size)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &limit, limitSize)
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &limit, limitSize)
        var on: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))

        let connected = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) == 0
            }
        }
        guard connected else { close(fd); return nil }
        return fd
    }

    private func send(_ fd: Int32, _ data: Data) -> Bool {
        data.withUnsafeBytes { buffer in
            var sent = 0
            while sent < buffer.count {
                let n = write(fd, buffer.baseAddress! + sent, buffer.count - sent)
                if n < 0 && errno == EINTR { continue }
                guard n > 0 else { return false }
                sent += n
            }
            return true
        }
    }

    /// Exactly `count` bytes. Throws EAGAIN when time ran out, else EPIPE.
    private func receive(_ fd: Int32, _ count: Int) throws -> Data {
        var data = Data(count: count)
        var got = 0
        while got < count {
            let (n, code) = data.withUnsafeMutableBytes { buffer in
                (read(fd, buffer.baseAddress! + got, count - got), errno)
            }
            if n < 0 && code == EINTR { continue }
            guard n > 0 else { throw POSIXError(n < 0 && code == EAGAIN ? .EAGAIN : .EPIPE) }
            got += n
        }
        return data
    }
}
