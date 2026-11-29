#import <Foundation/Foundation.h>
#import <Security/Security.h>

// Password bytes travel only through the private pipes; stderr never contains
// Security.framework details. Only errSecItemNotFound maps to "missing".
int main(int argc, const char *argv[]) {
  @autoreleasepool {
    if (argc != 4) return 1;
    if (SecKeychainSetUserInteractionAllowed(false) != errSecSuccess) return 1;
    NSString *operation = @(argv[1]);
    NSDictionary *query = @{
      (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
      (__bridge id)kSecAttrService: @(argv[2]),
      (__bridge id)kSecAttrAccount: @(argv[3])
    };
    OSStatus status;
    if ([operation isEqualToString:@"set"]) {
      NSData *data = [[NSFileHandle fileHandleWithStandardInput] readDataToEndOfFile];
      NSDictionary *attributes = @{(__bridge id)kSecValueData: data};
      status = SecItemUpdate((__bridge CFDictionaryRef)query, (__bridge CFDictionaryRef)attributes);
      if (status == errSecItemNotFound) {
        NSMutableDictionary *item = [query mutableCopy];
        [item addEntriesFromDictionary:attributes];
        status = SecItemAdd((__bridge CFDictionaryRef)item, NULL);
      }
    } else if ([operation isEqualToString:@"delete"]) {
      status = SecItemDelete((__bridge CFDictionaryRef)query);
    } else if ([operation isEqualToString:@"has"] || [operation isEqualToString:@"get"]) {
      NSMutableDictionary *match = [query mutableCopy];
      BOOL read = [operation isEqualToString:@"get"];
      if (read) match[(__bridge id)kSecReturnData] = @YES;
      CFTypeRef result = NULL;
      status = SecItemCopyMatching((__bridge CFDictionaryRef)match, read ? &result : NULL);
      NSData *data = CFBridgingRelease(result);
      if (status == errSecSuccess && read) {
        if (![data isKindOfClass:[NSData class]]) return 1;
        [[NSFileHandle fileHandleWithStandardOutput] writeData:data];
      }
    } else {
      return 1;
    }
    return status == errSecSuccess ? 0 : (status == errSecItemNotFound ? 3 : 1);
  }
}
