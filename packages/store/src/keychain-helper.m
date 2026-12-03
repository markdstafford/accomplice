#import <Foundation/Foundation.h>
#import <Security/Security.h>
#include <fcntl.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>

#ifdef ACCOMPLICE_INSTALLED
#include <mach-o/dyld.h>
#include <limits.h>
#include <pwd.h>
#include <stdlib.h>

static id openLoginKeychain(void) {
  struct passwd *account = getpwuid(geteuid());
  if (!account || !account->pw_dir || account->pw_dir[0] != '/') return nil;
  NSString *path = [@(account->pw_dir) stringByAppendingPathComponent:@"Library/Keychains/login.keychain-db"];
  SecKeychainRef keychain = NULL;
  if (SecKeychainOpen(path.fileSystemRepresentation, &keychain) != errSecSuccess) return nil;
  id login = CFBridgingRelease(keychain);
  SecKeychainStatus status = 0;
  if (SecKeychainGetStatus((__bridge SecKeychainRef)login, &status) != errSecSuccess ||
      !(status & kSecUnlockStateStatus)) return nil;
  return login;
}

// Capture the signed executables' designated requirements in a file-keychain
// ACL. In particular, never use a null trusted list (all applications).
static OSStatus addInstalledItem(NSMutableDictionary *item, BOOL bearer, id login) {
  char executable[PATH_MAX];
  uint32_t size = sizeof(executable);
  char canonical[PATH_MAX];
  if (_NSGetExecutablePath(executable, &size) != 0 ||
      !realpath(executable, canonical)) return errSecParam;
  NSString *helper = @(canonical);
  NSString *marker = @"/Contents/Resources/service/";
  NSRange relative = [helper rangeOfString:marker options:NSBackwardsSearch];
  if (relative.location == NSNotFound) return errSecParam;
  NSString *client = [[helper substringToIndex:relative.location]
    stringByAppendingString:@"/Contents/MacOS/accomplice-mac"];

  SecTrustedApplicationRef trustedHelper = NULL, trustedClient = NULL;
  SecAccessRef access = NULL;
  OSStatus status = SecTrustedApplicationCreateFromPath(helper.fileSystemRepresentation, &trustedHelper);
  if (status == errSecSuccess && bearer)
    status = SecTrustedApplicationCreateFromPath(client.fileSystemRepresentation, &trustedClient);
  if (status == errSecSuccess) {
    NSArray *trusted = bearer
      ? @[(__bridge id)trustedHelper, (__bridge id)trustedClient]
      : @[(__bridge id)trustedHelper];
    status = SecAccessCreate(CFSTR("Accomplice"), (__bridge CFArrayRef)trusted, &access);
  }
  if (status == errSecSuccess) {
    item[(__bridge id)kSecAttrAccess] = (__bridge id)access;
    [item removeObjectForKey:(__bridge id)kSecMatchSearchList];
    item[(__bridge id)kSecUseKeychain] = login;
    status = SecItemAdd((__bridge CFDictionaryRef)item, NULL);
  }
  if (access) CFRelease(access);
  if (trustedClient) CFRelease(trustedClient);
  if (trustedHelper) CFRelease(trustedHelper);
  return status;
}
#endif

static OSStatus addItem(NSMutableDictionary *item, id login) {
#ifdef ACCOMPLICE_INSTALLED
  BOOL bearer = [item[(__bridge id)kSecAttrService] isEqual:@"com.accomplice.service"] &&
    [item[(__bridge id)kSecAttrAccount] isEqual:@"local-access"];
  return addInstalledItem(item, bearer, login);
#else
  (void)login;
  return SecItemAdd((__bridge CFDictionaryRef)item, NULL);
#endif
}

// Password bytes travel only through the private pipes; stderr never contains
// Security.framework details. Only errSecItemNotFound maps to "missing".
int main(int argc, const char *argv[]) {
  @autoreleasepool {
    if (argc < 4) return 1;
    NSString *operation = @(argv[1]);
    BOOL staging = [operation isEqualToString:@"stage"];
    BOOL retiring = [operation isEqualToString:@"retire"];
    if (staging || retiring) {
      if (argc != 5) return 1;
      int guard = open(argv[4], O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC, 0600);
      struct stat info;
      if (guard < 0 || fstat(guard, &info) != 0 || !S_ISREG(info.st_mode) ||
          info.st_uid != geteuid() || (info.st_mode & 077) != 0 ||
          flock(guard, LOCK_EX | LOCK_NB) != 0) return 1;
      // Never release the fence until the Keychain operation has finished.
      // The descriptor is closed by the OS on process exit.
    } else if (argc != 4) return 1;
    if (SecKeychainSetUserInteractionAllowed(false) != errSecSuccess) return 1;
    NSString *itemService = @(argv[2]);
    NSString *itemAccount = @(argv[3]);
    NSMutableDictionary *query = [@{
      (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
      (__bridge id)kSecAttrService: itemService,
      (__bridge id)kSecAttrAccount: itemAccount
    } mutableCopy];
    id login = nil;
#ifdef ACCOMPLICE_INSTALLED
    login = openLoginKeychain();
    if (!login) return 1;
    query[(__bridge id)kSecMatchSearchList] = @[login];
#endif
    OSStatus status;
    if (staging || [operation isEqualToString:@"set"]) {
      if (staging) {
        // A retired service cannot feed a stage helper that acquires the fence late.
        unsigned char ready = 1;
        if (write(STDOUT_FILENO, &ready, 1) != 1) return 1;
      }
      NSData *data = [[NSFileHandle fileHandleWithStandardInput] readDataToEndOfFile];
      if (staging && data.length == 0) return 1;
      NSDictionary *attributes = @{(__bridge id)kSecValueData: data};
      if (staging) {
        NSMutableDictionary *item = [query mutableCopy];
        [item addEntriesFromDictionary:attributes];
        return addItem(item, login) == errSecSuccess ? 0 : 1;
      }
#ifdef ACCOMPLICE_INSTALLED
      // Bearer bootstrap observes an absence before generating bytes. A
      // concurrent creator must not be overwritten, even under an unexpected
      // Keychain race; the next boot will read the existing item.
      if ([itemService isEqual:@"com.accomplice.service"] && [itemAccount isEqual:@"local-access"]) {
        NSMutableDictionary *item = [query mutableCopy];
        [item addEntriesFromDictionary:attributes];
        return addItem(item, login) == errSecSuccess ? 0 : 1;
      }
#endif
      status = SecItemUpdate((__bridge CFDictionaryRef)query, (__bridge CFDictionaryRef)attributes);
      if (status == errSecItemNotFound) {
        NSMutableDictionary *item = [query mutableCopy];
        [item addEntriesFromDictionary:attributes];
        status = addItem(item, login);
      }
    } else if (retiring || [operation isEqualToString:@"delete"]) {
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
