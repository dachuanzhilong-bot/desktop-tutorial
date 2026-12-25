//! Makes solved flops small for shipping (REFACTOR_PLAN 6-4): every `<scenario>/<n>.bin` of a directory is replaced by its
//! packed form (`TSPK`, `tessera_solver::packed`), from which the app gets back the same bytes.
//!
//!   pack_flops <gen_postflop's output directory>
//!
//! A file that is packed already is left as it is. The data-pack workflow runs it on its own copy of a PC's raw output,
//! after `flop_equity` and before `web/scripts/pack-postflop.mjs`.
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tessera_solver::packed::pack;

/// files there, files packed now, and the bytes of all of them before and after
#[derive(Default)]
struct Done {
    files: usize,
    packed: usize,
    before: usize,
    after: usize,
}

fn sorted(dir: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = std::fs::read_dir(dir).unwrap_or_else(|e| panic!("{}: {}", dir.display(), e)).map(|e| e.unwrap().path()).collect();
    v.sort();
    v
}

/// Packs the flops of all scenarios, one per core at a time.
fn pack_all(dir: &Path) -> Result<Done, String> {
    let files = sorted(dir).into_iter().filter(|p| p.is_dir()).flat_map(|scenario| sorted(&scenario)).filter(|p| p.extension().is_some_and(|e| e == "bin"));
    let (left, done) = (Mutex::new(files.collect::<Vec<_>>().into_iter()), Mutex::new(Done::default()));
    let one = |file: PathBuf| -> Result<(), String> {
        let named = |e: &dyn std::fmt::Display| format!("{}: {}", file.display(), e);
        let bytes = std::fs::read(&file).map_err(|e| named(&e))?;
        let packed = if bytes.starts_with(b"TSPK") { None } else { Some(pack(&bytes).map_err(|e| named(&e))?) };
        if let Some(packed) = &packed {
            std::fs::write(&file, packed).map_err(|e| named(&e))?;
        }
        let mut done = done.lock().unwrap();
        done.files += 1;
        done.packed += packed.is_some() as usize;
        done.before += bytes.len();
        done.after += packed.map_or(bytes.len(), |p| p.len());
        Ok(())
    };
    let next = || left.lock().unwrap().next();
    std::thread::scope(|s| {
        let cores = std::thread::available_parallelism().map_or(1, |n| n.get());
        let workers: Vec<_> = (0..cores).map(|_| s.spawn(|| std::iter::from_fn(next).try_for_each(one))).collect();
        workers.into_iter().try_for_each(|w| w.join().unwrap())
    })?;
    Ok(done.into_inner().unwrap())
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [dir] = args.as_slice() else {
        eprintln!("usage: pack_flops <gen_postflop's output directory>");
        std::process::exit(2);
    };
    match pack_all(Path::new(dir)) {
        Ok(d) => println!("{} of {} files packed: {:.1} MB are now {:.1} MB", d.packed, d.files, d.before as f64 / 1e6, d.after as f64 / 1e6),
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tessera_solver::packed::unpack;

    #[test]
    fn every_flop_of_a_directory_is_packed_once() {
        let fixture = |name: &str| std::fs::read(format!("{}/../web/src/lib/__tests__/fixtures/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap();
        let (small, large) = (fixture("tsp1-v3.bin"), fixture("tsp1-v3-e2e.bin"));
        let dir = std::env::temp_dir().join(format!("tessera-pack-flops-{}", std::process::id()));
        for (file, bytes) in [("a/0.bin", &small), ("a/1.bin", &large), ("b/0.bin", &small), ("b/0.g1.json", &vec![b'{']), ("index.json", &vec![b'{'])] {
            std::fs::create_dir_all(dir.join(file).parent().unwrap()).unwrap();
            std::fs::write(dir.join(file), bytes).unwrap();
        }
        let read = |file: &str| std::fs::read(dir.join(file)).unwrap();
        let done = pack_all(&dir).unwrap();
        assert_eq!((done.files, done.packed, done.before), (3, 3, 2 * small.len() + large.len()));
        assert_eq!(done.after, ["a/0.bin", "a/1.bin", "b/0.bin"].map(|f| read(f).len()).iter().sum::<usize>());
        assert!(unpack(&read("a/0.bin")).unwrap() == small && unpack(&read("a/1.bin")).unwrap() == large && unpack(&read("b/0.bin")).unwrap() == small);
        assert_eq!((read("b/0.g1.json"), read("index.json")), (vec![b'{'], vec![b'{']), "other files stay as they are");

        let first = read("a/1.bin");
        assert_eq!(pack_all(&dir).unwrap().packed, 0, "packed already");
        assert!(read("a/1.bin") == first);

        std::fs::write(dir.join("b/7.bin"), &small[..100]).unwrap();
        assert!(pack_all(&dir).err().unwrap().contains("b/7.bin"), "the file that cannot be packed is named");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
