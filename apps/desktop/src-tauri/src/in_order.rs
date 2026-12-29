//! The one order in which a thread may take these locks, one while it holds another: from above to below, never back. Two threads
//! that take two of them the other way round wait for each other for ever. What a `Drop` takes counts too: an `Up` that leaves the
//! map of uploads gives its number back (`away::Place`) while that map is held. A lock in an expression is held to the end of
//! its statement. In the tests every lock looks after this (`locked`), whether or not another thread is there.

use std::sync::{Mutex, MutexGuard};

#[derive(Clone, Copy, Debug, PartialEq, PartialOrd)]
pub enum At {
  /// parts.rs: the tries that run.
  #[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
  Stops,
  /// taken_back.rs: what he took back, and under it the forms (forms.rs).
  TakenBack,
  Forms,
  /// away.rs: the uploads. Under it whichever of these: what iOS has from an earlier start, the early request of one, the numbers.
  Ups,
  Earlier,
  Early,
  Places,
  /// Under any of them, and nothing under these but the time he left.
  Stopped,
  Paces,
  Keys,
  Waits,
  Versions,
  Left,
  Last,
}

#[cfg(not(test))]
pub type Locked<'a, T> = MutexGuard<'a, T>;

#[cfg(not(test))]
pub fn locked<T>(_at: At, lock: &Mutex<T>) -> Locked<'_, T> {
  lock.lock().unwrap_or_else(|e| e.into_inner())
}

#[cfg(test)]
pub use looks::{locked, Locked};

#[cfg(test)]
mod looks {
  use std::cell::RefCell;
  use std::ops::{Deref, DerefMut};

  use super::*;

  thread_local!(static HELD: RefCell<Vec<At>> = const { RefCell::new(Vec::new()) });

  pub struct Locked<'a, T>(MutexGuard<'a, T>, At);

  #[track_caller]
  pub fn locked<T>(at: At, lock: &Mutex<T>) -> Locked<'_, T> {
    HELD.with_borrow_mut(|held| {
      let wrong = held.iter().find(|one| **one >= at).copied();
      // A panic inside a panic would end all tests.
      assert!(wrong.is_none() || std::thread::panicking(), "{at:?} is taken while {wrong:?} is held");
      held.push(at);
    });
    Locked(lock.lock().unwrap_or_else(|e| e.into_inner()), at)
  }

  impl<T> Drop for Locked<'_, T> {
    fn drop(&mut self) {
      HELD.with_borrow_mut(|held| held.iter().rposition(|one| *one == self.1).map(|at| held.remove(at)));
    }
  }

  impl<T> Deref for Locked<'_, T> {
    type Target = T;
    fn deref(&self) -> &T {
      &self.0
    }
  }

  impl<T> DerefMut for Locked<'_, T> {
    fn deref_mut(&mut self) -> &mut T {
      &mut self.0
    }
  }

  #[test]
  fn the_other_way_round_is_seen_without_a_second_thread() {
    let (ups, places) = (Mutex::new(1), Mutex::new(2));
    {
      let _ups = locked(At::Ups, &ups);
      assert_eq!(*locked(At::Places, &places), 2);
      assert_eq!(*locked(At::Places, &places), 2);
    }
    let wrong = std::panic::catch_unwind(|| {
      let _places = locked(At::Places, &places);
      let _ups = locked(At::Ups, &ups);
    });
    assert!(wrong.is_err());
    assert_eq!(*locked(At::Ups, &ups), 1, "nothing is held any more");
  }
}
