#pragma once
#include "Model.hpp"
#import <Foundation/Foundation.h>
#include <algorithm>
#include <array>
#include <charconv>
#include <cstdlib>
#include <cstring>
#include <new>
#include <string>
#include <string_view>
#include <utility>

namespace ghost {

// Snapshot keys are fixed ASCII field names. Bytewise key ordering avoids the
// locale-aware sort overhead in Foundation's sorted-key serializer.
class SnapshotJSON {
  // Transfer the encoded buffer to the existing ghost_free() interface without
  // duplicating a potentially large snapshot at the end of serialization.
  struct Buffer {
    char *data = nullptr;
    size_t count = 0, capacity = 0;

    Buffer() = default;
    Buffer(const Buffer &) = delete;
    Buffer &operator=(const Buffer &) = delete;
    ~Buffer() { std::free(data); }

    void reserve(size_t bytes) {
      if (bytes <= capacity)
        return;
      auto expanded =
          std::max(bytes, std::max(size_t(4096), capacity + capacity / 2));
      auto replacement = static_cast<char *>(std::realloc(data, expanded));
      if (!replacement)
        throw std::bad_alloc();
      data = replacement;
      capacity = expanded;
    }

    void append(std::string_view bytes) {
      if (bytes.empty())
        return;
      reserve(count + bytes.size());
      std::memcpy(data + count, bytes.data(), bytes.size());
      count += bytes.size();
    }

    void operator+=(std::string_view bytes) { append(bytes); }

    void push_back(char byte) {
      reserve(count + 1);
      data[count++] = byte;
    }

    char *release() {
      push_back('\0');
      return std::exchange(data, nullptr);
    }
  } output;

  void appendString(std::string_view bytes) {
    constexpr char hex[] = "0123456789abcdef";
    output.push_back('"');
    size_t start = 0;
    for (size_t i = 0; i < bytes.size(); ++i) {
      auto c = static_cast<unsigned char>(bytes[i]);
      if (c >= 0x20 && c != '"' && c != '\\' && c != '/')
        continue;
      output.append(bytes.substr(start, i - start));
      start = i + 1;
      switch (c) {
      case '\b':
        output += "\\b";
        break;
      case '\f':
        output += "\\f";
        break;
      case '\n':
        output += "\\n";
        break;
      case '\r':
        output += "\\r";
        break;
      case '\t':
        output += "\\t";
        break;
      case '"':
      case '\\':
      case '/':
        output.push_back('\\');
        output.push_back(c);
        break;
      default:
        output += "\\u00";
        output.push_back(hex[c >> 4]);
        output.push_back(hex[c & 15]);
      }
    }
    output.append(bytes.substr(start));
    output.push_back('"');
  }

  template <typename Integer> bool appendInteger(Integer value) {
    char digits[24];
    auto result = std::to_chars(digits, digits + sizeof(digits), value);
    if (result.ec != std::errc{})
      return false;
    output.append({digits, size_t(result.ptr - digits)});
    return true;
  }

  bool appendNumber(NSNumber *value) {
    if (CFGetTypeID((__bridge CFTypeRef)value) == CFBooleanGetTypeID()) {
      output += value.boolValue ? "true" : "false";
      return true;
    }
    switch (*value.objCType) {
    case 'C':
    case 'S':
    case 'I':
    case 'L':
    case 'Q':
      return appendInteger(value.unsignedLongLongValue);
    case 'c':
    case 's':
    case 'i':
    case 'l':
    case 'q':
      return appendInteger(value.longLongValue);
    default:
      return false;
    }
  }

  bool appendObject(NSDictionary *object) {
    struct Field {
      std::string_view bytes;
      __unsafe_unretained NSString *key;
    };
    std::array<Field, 32> fields;
    const size_t count = object.count;
    if (count > fields.size())
      return false;
    size_t index = 0;
    for (NSString *key in object) {
      if (![key isKindOfClass:NSString.class])
        return false;
      const char *bytes = key.UTF8String;
      if (!bytes)
        return false;
      fields[index++] = {
          {bytes, [key lengthOfBytesUsingEncoding:NSUTF8StringEncoding]}, key};
    }
    std::sort(fields.begin(), fields.begin() + count,
              [](const Field &left, const Field &right) {
                return left.bytes < right.bytes;
              });
    output.push_back('{');
    for (size_t i = 0; i < count; ++i) {
      if (i)
        output.push_back(',');
      appendString(fields[i].bytes);
      output.push_back(':');
      if (!append(object[fields[i].key]))
        return false;
    }
    output.push_back('}');
    return true;
  }

  bool append(id value) {
    if (value == NSNull.null) {
      output += "null";
      return true;
    }
    if ([value isKindOfClass:NSString.class]) {
      NSString *string = value;
      const char *bytes = string.UTF8String;
      if (!bytes)
        return false;
      appendString(
          {bytes, [string lengthOfBytesUsingEncoding:NSUTF8StringEncoding]});
      return true;
    }
    if ([value isKindOfClass:NSNumber.class])
      return appendNumber(value);
    if ([value isKindOfClass:NSDictionary.class])
      return appendObject(value);
    if ([value isKindOfClass:NSArray.class]) {
      output.push_back('[');
      bool needComma = false;
      for (id element in (NSArray *)value) {
        @autoreleasepool {
          if (needComma)
            output.push_back(',');
          if (!append(element))
            return false;
          needComma = true;
        }
      }
      output.push_back(']');
      return true;
    }
    return false;
  }

public:
  static size_t encodedSize(NSDictionary *value) {
    SnapshotJSON writer;
    require(writer.append(value), "report value cannot be encoded");
    return writer.output.count;
  }
  static char *encode(NSDictionary *snapshot) {
    try {
      SnapshotJSON writer;
      NSArray *instructions = snapshot[@"instructions"];
      if ([instructions isKindOfClass:NSArray.class])
        writer.output.reserve(instructions.count * 320);
      if (writer.append(snapshot))
        return writer.output.release();
    } catch (const std::bad_alloc &) {
      return nullptr;
    }
    NSData *json =
        [NSJSONSerialization dataWithJSONObject:snapshot
                                        options:NSJSONWritingSortedKeys
                                          error:nil];
    return json ? strndup((const char *)json.bytes, json.length) : nullptr;
  }
};

} // namespace ghost
