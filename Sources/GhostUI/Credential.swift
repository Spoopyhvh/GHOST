import Foundation
import Security

enum Credential {
  static var match: [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "studio.ghost.mac.http", kSecAttrAccount as String: "loopback",
    ]
  }
  static func save(_ token: String) throws {
    let data = Data(token.utf8)
    var code = SecItemUpdate(match as CFDictionary, [kSecValueData as String: data] as CFDictionary)
    if code == errSecItemNotFound {
      var item = match
      item[kSecValueData as String] = data
      item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
      code = SecItemAdd(item as CFDictionary, nil)
    }
    guard code == errSecSuccess else { throw Failure(message: "Keychain error \(code)") }
  }
  static func read() throws -> String {
    var query = match
    query[kSecReturnData as String] = true
    var result: CFTypeRef?
    let code = SecItemCopyMatching(query as CFDictionary, &result)
    guard code == errSecSuccess, let data = result as? Data,
      let token = String(data: data, encoding: .utf8)
    else { throw Failure(message: "Keychain lookup returned \(code)") }
    return token
  }
}
