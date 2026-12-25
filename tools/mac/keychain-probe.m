// Signing CI only. The file is selected at compile time; no default or
// fallback keychain, no search-list modifications, no native window launch.
#import <Foundation/Foundation.h>
#import <Security/Security.h>
#include <string.h>

#ifndef ACCOMPLICE_TEST_KEYCHAIN_PATH
#error "This probe must name a disposable Keychain file at compile time"
#endif

static NSData *trustedData(SecTrustedApplicationRef application) {
  CFDataRef data = NULL;
  if (SecTrustedApplicationCopyData(application, &data) != errSecSuccess) return nil;
  return CFBridgingRelease(data);
}

static NSArray *describeACL(SecAccessRef access, const char *helper) {
  CFArrayRef raw = NULL;
  if (helper) {
    raw = SecAccessCopyMatchingACLList(access, kSecACLAuthorizationDecrypt);
  } else if (SecAccessCopyACLList(access, &raw) != errSecSuccess) {
    return nil;
  }
  NSArray *entries = CFBridgingRelease(raw);
  if (entries.count == 0) return nil;
  NSData *expected = nil;
  if (helper) {
    SecTrustedApplicationRef application = NULL;
    if (SecTrustedApplicationCreateFromPath(helper, &application) != errSecSuccess || !application)
      return nil;
    expected = trustedData(application);
    CFRelease(application);
    if (!expected) return nil;
  }
  NSMutableArray *result = [NSMutableArray array];
  for (id entry in entries) {
    SecACLRef acl = (__bridge SecACLRef)entry;
    CFArrayRef rawApps = NULL;
    CFStringRef rawDescription = NULL;
    SecKeychainPromptSelector prompt = 0;
    if (SecACLCopyContents(acl, &rawApps, &rawDescription, &prompt) != errSecSuccess)
      return nil;
    NSArray *apps = CFBridgingRelease(rawApps);
    NSString *description = CFBridgingRelease(rawDescription);
    NSMutableArray *trusted = [NSMutableArray array];
    for (id app in apps) {
      NSData *data = trustedData((__bridge SecTrustedApplicationRef)app);
      if (!data) return nil;
      [trusted addObject:[data base64EncodedStringWithOptions:0]];
    }
    if (helper && (trusted.count != 1 || ![trusted.firstObject isEqual:[expected base64EncodedStringWithOptions:0]]))
      return nil;
    NSArray *authorizations = CFBridgingRelease(SecACLCopyAuthorizations(acl));
    [result addObject:@{
      @"trusted": apps ? trusted : (id)@"all-applications",
      @"prompt": @(prompt),
      @"description": description ?: @"",
      @"authorizations": authorizations ?: @[]
    }];
  }
  return result;
}

int main(int argc, const char **argv) {
  @autoreleasepool {
    if (argc < 4 || argc > 5 || SecKeychainSetUserInteractionAllowed(false) != errSecSuccess)
      return 1;
    SecKeychainRef keychain = NULL;
    if (SecKeychainOpen(ACCOMPLICE_TEST_KEYCHAIN_PATH, &keychain) != errSecSuccess || !keychain)
      return 1;
    id handle = CFBridgingRelease(keychain);
    NSString *mode = @(argv[1]);
    NSString *service = @(argv[2]);
    NSString *account = @(argv[3]);
    if ([mode isEqual:@"seed"] && [service isEqual:@"com.accomplice.service"] &&
        [account isEqual:@"local-access"]) {
      // An invented development item, in this disposable file only.
      const char fixture[] = "invented development password";
      return SecKeychainAddGenericPassword((__bridge SecKeychainRef)handle,
        (UInt32)strlen(argv[2]), argv[2], (UInt32)strlen(argv[3]), argv[3],
        (UInt32)(sizeof(fixture) - 1), fixture, NULL) == errSecSuccess ? 0 : 1;
    }

    SecKeychainItemRef item = NULL;
    UInt32 length = 0;
    void *data = NULL;
    BOOL reading = [mode isEqual:@"direct"] || [mode isEqual:@"snapshot"];
    OSStatus status = SecKeychainFindGenericPassword((__bridge SecKeychainRef)handle,
      (UInt32)strlen(service.UTF8String), service.UTF8String,
      (UInt32)strlen(account.UTF8String), account.UTF8String,
      reading ? &length : NULL, reading ? &data : NULL, &item);
    id retainedItem = CFBridgingRelease(item);
    if ([mode isEqual:@"direct"]) {
      if (data) SecKeychainItemFreeContent(NULL, data);
      if (status == errSecSuccess) return 0;
      // Report the exact refusal, never a password.
      printf("%d\n", (int)status);
      return status == errSecAuthFailed || status == errSecInteractionNotAllowed ||
             status == errSecItemNotFound || status == errSecUserCanceled ? 3 : 1;
    }
    NSData *bytes = data ? [NSData dataWithBytes:data length:length] : nil;
    if (data) SecKeychainItemFreeContent(NULL, data);
    if (status != errSecSuccess || !retainedItem) return 1;
    SecAccessRef rawAccess = NULL;
    if (SecKeychainItemCopyAccess((__bridge SecKeychainItemRef)retainedItem, &rawAccess) != errSecSuccess ||
        !rawAccess) return 1;
    id access = CFBridgingRelease(rawAccess);
    NSArray *acl = describeACL((__bridge SecAccessRef)access, argc == 5 ? argv[4] : NULL);
    if (!acl) return 1;
    if ([mode isEqual:@"inspect"] && argc == 5) return 0;
    if (![mode isEqual:@"snapshot"] || !bytes) return 1;
    NSDictionary *snapshot = @{@"data": [bytes base64EncodedStringWithOptions:0], @"acl": acl};
    NSData *encoded = [NSJSONSerialization dataWithJSONObject:snapshot
      options:NSJSONWritingSortedKeys error:NULL];
    if (!encoded) return 1;
    [[NSFileHandle fileHandleWithStandardOutput] writeData:encoded];
    return 0;
  }
}
