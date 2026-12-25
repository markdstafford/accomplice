#[cfg(not(feature = "installed"))]
use std::{ffi::c_void, ptr, slice};

#[cfg(any(not(feature = "installed"), test))]
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};

#[cfg(any(not(feature = "installed"), test))]
use crate::local_service_settings::{KEYCHAIN_SERVICE, LOCAL_ACCESS_ITEM};

use super::NativeError;

#[cfg(any(not(feature = "installed"), test))]
#[derive(Debug)]
enum ReadFailure {
    ItemNotFound,
    Unavailable,
    Invalid,
}

#[cfg(any(not(feature = "installed"), test))]
trait Keychain {
    fn read(&self, service: &str, account: &str) -> Result<Vec<u8>, ReadFailure>;
}

pub fn local_access_secret() -> Result<Option<String>, NativeError> {
    #[cfg(not(feature = "installed"))]
    {
        read_secret(&SystemKeychain)
    }
    #[cfg(feature = "installed")]
    {
        use super::installed_bearer::{read_bearer, BearerFailure};

        let exe = std::env::current_exe()
            .and_then(std::fs::canonicalize)
            .map_err(|_| NativeError::KeychainUnavailable)?;
        let bundle = exe
            .ancestors()
            .nth(3)
            .filter(|path| path.extension().is_some_and(|ext| ext == "app"))
            .ok_or(NativeError::KeychainUnavailable)?;
        if exe != bundle.join("Contents/MacOS/accomplice-mac") {
            return Err(NativeError::KeychainUnavailable);
        }
        let helper = bundle.join("Contents/Resources/service/bin/keychain-helper");
        if !helper.is_file() || helper.canonicalize().ok().as_ref() != Some(&helper) {
            return Err(NativeError::KeychainUnavailable);
        }
        let generation =
            include_str!("../../../../../tools/mac/keychain-helper-generation.txt").trim();
        read_bearer(&helper, generation).map_err(|failure| match failure {
            BearerFailure::Unavailable => NativeError::KeychainUnavailable,
            BearerFailure::Invalid => NativeError::InvalidCredential,
        })
    }
}

#[cfg(any(not(feature = "installed"), test))]
fn read_secret(keychain: &impl Keychain) -> Result<Option<String>, NativeError> {
    match keychain.read(KEYCHAIN_SERVICE, LOCAL_ACCESS_ITEM) {
        Ok(bytes) => {
            // Match service access.ts: a canonical unpadded base64url-encoded 32-byte secret.
            // Decode into stack memory; do not return a malformed bearer over IPC.
            let mut decoded = [0; 32];
            if bytes.len() != 43 || URL_SAFE_NO_PAD.decode_slice(&bytes, &mut decoded) != Ok(32) {
                return Err(NativeError::InvalidCredential);
            }
            String::from_utf8(bytes)
                .map(Some)
                .map_err(|_| NativeError::InvalidCredential)
        }
        Err(ReadFailure::ItemNotFound) => Ok(None),
        Err(ReadFailure::Unavailable) => Err(NativeError::KeychainUnavailable),
        Err(ReadFailure::Invalid) => Err(NativeError::InvalidCredential),
    }
}

#[cfg(not(feature = "installed"))]
struct SystemKeychain;

// Preserve the development adapter's default-Keychain and prompt behavior.
#[cfg(not(feature = "installed"))]
#[link(name = "Security", kind = "framework")]
unsafe extern "C" {
    fn SecKeychainCopyDefault(keychain: *mut *const c_void) -> i32;
    fn SecKeychainFindGenericPassword(
        keychain: *const c_void,
        service_len: u32,
        service: *const u8,
        account_len: u32,
        account: *const u8,
        password_len: *mut u32,
        password: *mut *mut c_void,
        item: *mut *const c_void,
    ) -> i32;
    fn SecKeychainItemFreeContent(attributes: *mut c_void, data: *mut c_void) -> i32;
}

#[cfg(not(feature = "installed"))]
#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFRelease(obj: *const c_void);
}

#[cfg(not(feature = "installed"))]
const ITEM_NOT_FOUND: i32 = -25300; // errSecItemNotFound

#[cfg(not(feature = "installed"))]
impl Keychain for SystemKeychain {
    fn read(&self, service: &str, account: &str) -> Result<Vec<u8>, ReadFailure> {
        let mut keychain = ptr::null();
        let mut length = 0;
        let mut data = ptr::null_mut();
        // SAFETY: the ABI writes into the supplied pointers. Both identifiers
        // live for the entire call with their exact byte lengths. Release the
        // retained keychain and Security-owned bytes with the matching APIs.
        unsafe {
            if SecKeychainCopyDefault(&mut keychain) != 0 || keychain.is_null() {
                return Err(ReadFailure::Unavailable);
            }
            let status = SecKeychainFindGenericPassword(
                keychain,
                service.len() as u32,
                service.as_ptr(),
                account.len() as u32,
                account.as_ptr(),
                &mut length,
                &mut data,
                ptr::null_mut(),
            );
            CFRelease(keychain);
            match status {
                ITEM_NOT_FOUND => Err(ReadFailure::ItemNotFound),
                0 if data.is_null() => Err(ReadFailure::Invalid),
                0 => {
                    let result = if length == 43 {
                        Ok(slice::from_raw_parts(data.cast(), length as usize).to_vec())
                    } else {
                        Err(ReadFailure::Invalid)
                    };
                    SecKeychainItemFreeContent(ptr::null_mut(), data);
                    result
                }
                _ => Err(ReadFailure::Unavailable),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct FakeKeychain(Result<&'static [u8], ReadFailure>);

    impl Keychain for FakeKeychain {
        fn read(&self, service: &str, account: &str) -> Result<Vec<u8>, ReadFailure> {
            assert_eq!(
                (service, account),
                ("com.accomplice.service", "local-access")
            );
            match &self.0 {
                Ok(bytes) => Ok(bytes.to_vec()),
                Err(ReadFailure::ItemNotFound) => Err(ReadFailure::ItemNotFound),
                Err(ReadFailure::Invalid) => Err(ReadFailure::Invalid),
                Err(ReadFailure::Unavailable) => Err(ReadFailure::Unavailable),
            }
        }
    }

    #[test]
    fn only_missing_item_yields_no_secret() {
        assert_eq!(
            read_secret(&FakeKeychain(Err(ReadFailure::ItemNotFound))),
            Ok(None)
        );
        assert_eq!(
            read_secret(&FakeKeychain(Err(ReadFailure::Unavailable))),
            Err(NativeError::KeychainUnavailable)
        );
        assert_eq!(
            read_secret(&FakeKeychain(Err(ReadFailure::Invalid))),
            Err(NativeError::InvalidCredential)
        );
        for invalid in [
            b"not a token".as_slice(),
            b"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB",
        ] {
            assert_eq!(
                read_secret(&FakeKeychain(Ok(invalid))),
                Err(NativeError::InvalidCredential)
            );
        }
        let zeros = b"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
        assert_eq!(
            read_secret(&FakeKeychain(Ok(zeros))),
            Ok(Some(String::from_utf8(zeros.to_vec()).unwrap()))
        );
    }
}
