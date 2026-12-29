// Copyright © 2026 Sonomos, Inc. All rights reserved.
// What Safari calls for each browser.runtime.sendNativeMessage. It passes the
// message to the Locke app and gives back the app's answer. It keeps nothing and
// logs nothing: a message can hold the text of a person's prompt.

import Foundation
import SafariServices

@objc(SafariWebExtensionHandler)
final class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
    func beginRequest(with context: NSExtensionContext) {
        let message = (context.inputItems.first as? NSExtensionItem)?.userInfo?[SFExtensionMessageKey]
        DispatchQueue.global(qos: .userInitiated).async {
            let reply = NSExtensionItem()
            reply.userInfo = [SFExtensionMessageKey: LockeRelay(socketPath: Self.socketPath).answer(message)]
            context.completeRequest(returningItems: [reply])
        }
    }

    /// The app group is written into Info.plist by build-appex.sh, from the same
    /// value as the sandbox entitlement.
    private static let socketPath: String? = {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "LockeAppGroup") as? String else { return nil }
        return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)?
            .appendingPathComponent(LockeRelay.socketName).path
    }()
}
