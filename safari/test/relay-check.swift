// Copyright © 2026 Sonomos, Inc. All rights reserved.
// Drives LockeRelay from the command line: relay-check <socket> <timeout> < request.json
import Foundation

@main struct RelayCheck {
    static func main() throws {
        let relay = LockeRelay(socketPath: CommandLine.arguments[1], timeoutSeconds: Int(CommandLine.arguments[2])!)
        let request = try? JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile())
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: relay.answer(request)))
    }
}
