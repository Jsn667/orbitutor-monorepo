// The signature check of an OpenAI ID token (RS256, RFC 7518). The public key
// comes from a JWKS as the modulus `n` and the exponent `e`.
import Foundation
import Security

public enum RS256 {
  public static func verify(_ signed: Data, signature: Data, modulus: Data, exponent: Data) -> Bool {
    let der = sequence(integer(modulus) + integer(exponent))
    let attributes: [CFString: Any] = [
      kSecAttrKeyType: kSecAttrKeyTypeRSA,
      kSecAttrKeyClass: kSecAttrKeyClassPublic,
    ]
    guard !modulus.isEmpty, !exponent.isEmpty,
      let key = SecKeyCreateWithData(der as CFData, attributes as CFDictionary, nil)
    else { return false }
    return SecKeyVerifySignature(key, .rsaSignatureMessagePKCS1v15SHA256, signed as CFData, signature as CFData, nil)
  }

  /// An ASN.1 INTEGER: a leading zero keeps the number positive.
  private static func integer(_ bytes: Data) -> Data {
    let trimmed = Data(bytes.drop { $0 == 0 })
    let body = (trimmed.first ?? 0x80) & 0x80 != 0 ? Data([0]) + trimmed : trimmed
    return Data([0x02]) + length(body.count) + body
  }

  private static func sequence(_ body: Data) -> Data {
    Data([0x30]) + length(body.count) + body
  }

  private static func length(_ count: Int) -> Data {
    if count < 0x80 { return Data([UInt8(count)]) }
    let bytes = withUnsafeBytes(of: UInt32(count).bigEndian) { Data($0.drop { $0 == 0 }) }
    return Data([0x80 | UInt8(bytes.count)]) + bytes
  }
}
