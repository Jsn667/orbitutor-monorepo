// Which internet addresses the page reader may connect to (D-030): only public
// ones, and none in the phone's own networks. The IPv4 ranges are the
// desktop's (packages/server/src/agent/tools/safe-fetch.ts).
import Darwin
import Foundation

struct IPAddress: Equatable {
  /** 4 bytes (IPv4) or 16 bytes (IPv6), in network order. */
  let bytes: [UInt8]

  init?(bytes: [UInt8]) {
    guard bytes.count == 4 || bytes.count == 16 else { return nil }
    self.bytes = bytes
  }

  init?(_ text: String) {
    var v4 = in_addr()
    var v6 = in6_addr()
    if inet_pton(AF_INET, text, &v4) == 1 {
      bytes = withUnsafeBytes(of: &v4) { Array($0) }
    } else if inet_pton(AF_INET6, text, &v6) == 1 {
      bytes = withUnsafeBytes(of: &v6) { Array($0) }
    } else {
      return nil
    }
  }

  init?(_ address: UnsafePointer<sockaddr>) {
    switch Int32(address.pointee.sa_family) {
    case AF_INET:
      bytes = address.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { pointer in
        withUnsafeBytes(of: pointer.pointee.sin_addr) { Array($0) }
      }
    case AF_INET6:
      bytes = address.withMemoryRebound(to: sockaddr_in6.self, capacity: 1) { pointer in
        withUnsafeBytes(of: pointer.pointee.sin6_addr) { Array($0) }
      }
    default: return nil
    }
  }

  func isIn(_ network: [UInt8], _ prefix: Int) -> Bool {
    guard bytes.count == network.count else { return false }
    for bit in stride(from: 0, to: prefix, by: 8) {
      let mask = prefix - bit >= 8 ? UInt8(0xff) : ~(UInt8(0xff) >> (prefix - bit))
      if bytes[bit / 8] & mask != network[bit / 8] & mask { return false }
    }
    return true
  }

  func isIn(_ network: String, _ prefix: Int) -> Bool {
    IPAddress(network).map { isIn($0.bytes, prefix) } ?? false
  }

  private static let notPublicV4: [(String, Int)] = [
    ("0.0.0.0", 8),  // "this network"
    ("10.0.0.0", 8),  // private
    ("100.64.0.0", 10),  // carrier-grade NAT, Tailscale
    ("127.0.0.0", 8),  // loopback
    ("169.254.0.0", 16),  // link-local
    ("172.16.0.0", 12),  // private
    ("192.0.0.0", 24),  // IETF protocol assignments
    ("192.0.2.0", 24),  // documentation
    ("192.88.99.0", 24),  // 6to4 relay
    ("192.168.0.0", 16),  // private
    ("198.18.0.0", 15),  // benchmarking
    ("198.51.100.0", 24),  // documentation
    ("203.0.113.0", 24),  // documentation
    ("224.0.0.0", 4),  // multicast
    ("240.0.0.0", 4),  // reserved, broadcast
  ]
  /** Parts of the global IPv6 range that are not normal public addresses. */
  private static let notPublicV6: [(String, Int)] = [
    ("2001::", 23),  // protocol assignments, with Teredo
    ("2001:db8::", 32),  // documentation
    ("2002::", 16),  // 6to4
    ("3fff::", 20),  // documentation
  ]

  var isPublic: Bool {
    if bytes.count == 4 { return !Self.notPublicV4.contains { isIn($0.0, $0.1) } }
    // An IPv6-only mobile network gives an IPv4 server this address (NAT64).
    if isIn("64:ff9b::", 96) { return IPAddress(bytes: Array(bytes[12...]))!.isPublic }
    return isIn("2000::", 3) && !Self.notPublicV6.contains { isIn($0.0, $0.1) }
  }

  /** False for a private IPv4 address inside a NAT64 prefix of the network
      itself. `known` has the addresses of ipv4only.arpa, which show the prefix
      (RFC 7050, RFC 6052). */
  func isPublic(behind known: [IPAddress]) -> Bool {
    guard bytes.count == 16 else { return true }
    return known.filter { $0.bytes.count == 16 }.allSatisfy { sample in
      [32, 40, 48, 56, 64, 96].allSatisfy { prefix in
        let places = (prefix / 8..<16).filter { $0 != 8 }.prefix(4)
        let carried = places.map { sample.bytes[$0] }
        guard carried == [192, 0, 0, 170] || carried == [192, 0, 0, 171], isIn(sample.bytes, prefix)
        else { return true }
        return IPAddress(bytes: places.map { bytes[$0] })!.isPublic
      }
    }
  }

  /** True for an address in one of the phone's own networks. A device at home
      can have a public IPv6 address, in the same /48 as the phone. */
  func isNear(_ own: [OwnNetwork]) -> Bool {
    own.contains { isIn($0.address.bytes, $0.prefix) }
  }
}

struct OwnNetwork {
  let address: IPAddress
  let prefix: Int

  init(address: IPAddress, prefix: Int) {
    self.address = address
    self.prefix = address.bytes.count == 16 ? min(prefix, 48) : prefix
  }

  /** Nil when the system does not give the list. */
  static func all() -> [OwnNetwork]? {
    var first: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&first) == 0 else { return nil }
    defer { freeifaddrs(first) }
    return sequence(first: first, next: { $0?.pointee.ifa_next }).compactMap { item in
      guard let entry = item?.pointee, let raw = entry.ifa_addr, let address = IPAddress(raw)
      else { return nil }
      var prefix = address.bytes.count * 8
      // The family field of a netmask is not always set: read it as the address's family.
      if let mask = entry.ifa_netmask {
        let offset = address.bytes.count == 4 ? 4 : 8
        let bytes = UnsafeRawBufferPointer(start: mask, count: Int(mask.pointee.sa_len))
        prefix = bytes.dropFirst(offset).prefix(address.bytes.count).reduce(0) { $0 + $1.nonzeroBitCount }
      }
      return prefix == 0 ? nil : OwnNetwork(address: address, prefix: prefix)
    }
  }
}
