#include "SnapshotJSON.hpp"
#import <Foundation/Foundation.h>
#include <cassert>
#include <cstdlib>
#include <limits>
#include <memory>

static void compare(NSDictionary *snapshot) {
  auto bytes = std::unique_ptr<char, decltype(&std::free)>(
      ghost::SnapshotJSON::encode(snapshot), std::free);
  assert(bytes);
  NSData *candidate = [NSData dataWithBytes:bytes.get()
                                     length:std::strlen(bytes.get())];
  NSData *foundation =
      [NSJSONSerialization dataWithJSONObject:snapshot
                                      options:NSJSONWritingSortedKeys
                                        error:nil];
  assert([candidate isEqualToData:foundation]);
}

int main() {
  @autoreleasepool {
    const unichar controls[] = {0, 1, 8, 9, 10, 12, 13, 0x2028, 0x2029};
    NSString *controlText = [NSString stringWithCharacters:controls
                                                    length:std::size(controls)];
    compare(@{
      @"a" : @[
        controlText, @"🙂 ‘ñ’ / \" \\", NSNull.null, @YES, @NO,
        @(std::numeric_limits<long long>::lowest()),
        @(std::numeric_limits<unsigned long long>::max())
      ],
      @"empty" : @{},
      @"z" : @[ @1, @0 ]
    });
    compare(@{@"nonIntegral" : @0.25});
    NSMutableDictionary *large = [NSMutableDictionary dictionary];
    for (int i = 0; i < 33; ++i)
      large[[NSString stringWithFormat:@"key%d", i]] = @NO;
    compare(large);
  }
}
