//! The C ABI of the unpacker for flop files (`packed`): a small WebAssembly module of its own (`--features unpacker`,
//! `web/scripts/build-wasm.sh`).  It has to fit the app that reads with it, so it travels inside the app's code
//! (`web/src/lib/postflop/unpack.ts`) and not, like the solver, as a file that may be older or newer than that.
//!
//! `flop_buffer(n)` gives room for the `n` bytes of a packed file, `flop_unpack()` the place of the `TSP1` file (null: it
//! is damaged), `flop_length()` how many bytes that has.

use crate::packed::unpack;
use std::cell::RefCell;

thread_local! {
    /// the packed file, then the unpacked one
    static FILE: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[no_mangle]
pub extern "C" fn flop_buffer(n: usize) -> *mut u8 {
    FILE.with_borrow_mut(|file| {
        *file = vec![0; n];
        file.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn flop_unpack() -> *const u8 {
    FILE.with_borrow_mut(|file| {
        let v3 = unpack(file);
        *file = Vec::new();
        v3.map_or(std::ptr::null(), |v3| {
            *file = v3;
            file.as_ptr()
        })
    })
}

#[no_mangle]
pub extern "C" fn flop_length() -> usize {
    FILE.with_borrow(|file| file.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_goes_through_the_c_abi() {
        let fixture = |name: &str| std::fs::read(format!("{}/../web/src/lib/__tests__/fixtures/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap();
        let v3 = fixture("tsp1-v3.bin");
        let mut packed = crate::packed::pack(&v3).unwrap();
        let open = |packed: &[u8]| {
            unsafe { std::slice::from_raw_parts_mut(flop_buffer(packed.len()), packed.len()) }.copy_from_slice(packed);
            let at = flop_unpack();
            (!at.is_null()).then(|| unsafe { std::slice::from_raw_parts(at, flop_length()) }.to_vec())
        };
        assert!(open(&packed) == Some(v3));
        *packed.last_mut().unwrap() ^= 1;
        assert!(open(&packed).is_none());
        assert_eq!(flop_length(), 0, "nothing is left of a damaged file");
    }
}
