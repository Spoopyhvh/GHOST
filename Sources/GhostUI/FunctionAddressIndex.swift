// Legacy snapshots may have unsorted, nested, overlapping, or malformed ranges.
// Preserve the original last-containing-function-in-report-order rule for them.
func number(_ s: String) -> UInt64? {
  UInt64(s.lowercased().hasPrefix("0x") ? String(s.dropFirst(2)) : s, radix: 16)
}

struct FunctionAddressIndex {
  private struct Entry {
    let start, end: UInt64
    let sourceIndex: Int
  }
  private var entries: [Entry] = []
  private var disjointAndOrdered = true

  init() {}

  init<T>(_ functions: [T], bounds: (T) -> (String, String)) {
    entries.reserveCapacity(functions.count)
    for (i, function) in functions.enumerated() {
      let (first, last) = bounds(function)
      guard let start = number(first), let end = number(last), start < end else { continue }
      if let prior = entries.last, prior.end > start { disjointAndOrdered = false }
      entries.append(Entry(start: start, end: end, sourceIndex: i))
    }
  }

  func containing(_ address: UInt64) -> Int? {
    if !disjointAndOrdered {
      return entries.last { $0.start <= address && address < $0.end }?.sourceIndex
    }
    var lo = 0, hi = entries.count
    while lo < hi {
      let mid = lo + (hi - lo) / 2
      if entries[mid].end <= address { lo = mid + 1 } else { hi = mid }
    }
    guard lo < entries.count, entries[lo].start <= address else { return nil }
    return entries[lo].sourceIndex
  }
}
