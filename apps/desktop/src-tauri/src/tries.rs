// More than one try for the hub at once. A try begun while the line carried nothing hangs: its packets are lost, and the
// system sends them again after waits that double. A new one gets through as soon as the line is there. But on a full line
// the one that has stood longest is the nearest to its answer, so the first is never let go for a later one.

use std::future::Future;
use std::time::Duration;

use futures_util::future::select_all;
use tokio::time::Instant;

/// While he looks at the app and the hub was there a short time ago: the longest wait between two tries, and how long one
/// stands before a second goes beside it.
pub const SOON: Duration = Duration::from_secs(2);

/// How long `standing` tries may stand before another takes its place beside the first. The second gets longer than the
/// first had: on a slow line its greeting alone takes a while.
pub fn stands(standing: usize) -> Duration {
  if standing < 2 { SOON } else { SOON * 2 }
}

/// The first of the tries that gets through, never more than two at once; the others are let go. `tries`: those that stand
/// already, after which none is begun at once where `stays` says that the youngest of two is good. `last_word`: asked of one
/// that ended while another stands, whether the hub itself said no: it says it to the others too. `another`: ends once a new
/// one is due beside so many, the youngest begun then.
pub async fn first<F, T, E, M>(tries: &mut Vec<F>, stays: bool, begin: impl Fn() -> F, last_word: impl Fn(&E) -> bool, another: impl Fn(usize, Instant) -> M) -> Result<T, E>
where
  F: Future<Output = Result<T, E>> + Unpin,
  M: Future<Output = ()>,
{
  let mut begun = Instant::now();
  let mut due = !stays || tries.len() < 2;
  loop {
    if due {
      tries.truncate(1);
      tries.push(begin());
      begun = Instant::now();
    }
    let another = another(tries.len(), begun);
    let done = tokio::select! {
      biased;
      (done, at, _) = select_all(tries.iter_mut()) => {
        drop(tries.remove(at));
        done
      }
      () = another => {
        due = true;
        continue;
      }
    };
    match done {
      Err(error) if !tries.is_empty() && !last_word(&error) => due = false,
      done => {
        tries.clear();
        return done;
      }
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::cell::Cell;
  use std::pin::Pin;

  type Told = Result<usize, &'static str>;
  type One<'a> = Pin<Box<dyn Future<Output = Told> + 'a>>;

  /// Each try as (ms until it ends, how), those after them hang, another due after 50 ms: what came of it, how many were begun and the most at once.
  async fn run(plan: &[(u64, Told)]) -> (Told, usize, usize) {
    struct Stands<'a>(&'a Cell<usize>);
    impl Drop for Stands<'_> {
      fn drop(&mut self) {
        self.0.set(self.0.get() - 1);
      }
    }
    let (begun, now, most) = (Cell::new(0), Cell::new(0), Cell::new(0));
    let begin = || -> One {
      let (ms, told) = plan.get(begun.replace(begun.get() + 1)).copied().unwrap_or((60_000, Ok(usize::MAX)));
      now.set(now.get() + 1);
      most.set(most.get().max(now.get()));
      let stands = Stands(&now);
      Box::pin(async move {
        let _stands = stands;
        tokio::time::sleep(Duration::from_millis(ms)).await;
        told
      })
    };
    let due = |_, begun| tokio::time::sleep_until(begun + Duration::from_millis(50));
    let said = first(&mut Vec::new(), false, begin, |why| *why == "refused", due).await;
    assert_eq!(now.get(), 0);
    (said, begun.get(), most.get())
  }

  #[tokio::test]
  async fn a_later_try_gets_through_beside_one_that_hangs() {
    assert_eq!(run(&[(60_000, Ok(0)), (60_000, Ok(1)), (10, Ok(2))]).await, (Ok(2), 3, 2));
  }

  #[tokio::test]
  async fn the_first_is_never_let_go_for_a_later_one() {
    assert_eq!(run(&[(1500, Ok(0))]).await.0, Ok(0));
  }

  #[tokio::test]
  async fn one_that_fails_leaves_the_other_and_the_hubs_own_no_ends_both() {
    assert_eq!(run(&[(1500, Ok(0)), (10, Err("lost"))]).await.0, Ok(0));
    assert_eq!(run(&[(60_000, Ok(0)), (10, Err("refused"))]).await, (Err("refused"), 2, 2));
    assert_eq!(run(&[(10, Err("lost"))]).await, (Err("lost"), 1, 1));
  }
}
