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
/// already. `last_word`: asked of one that
/// ended while another stands, whether the hub itself said no: it says it to the others too. `another`: ends once a new one is due beside
/// so many, the youngest of them begun then.
pub async fn first<F, T, E, M>(tries: &mut Vec<F>, begin: impl Fn() -> F, last_word: impl Fn(&E) -> bool, another: impl Fn(usize, Instant) -> M) -> Result<T, E>
where
  F: Future<Output = Result<T, E>> + Unpin,
  M: Future<Output = ()>,
{
  loop {
    tries.truncate(1);
    tries.push(begin());
    let another = another(tries.len(), Instant::now());
    tokio::pin!(another);
    loop {
      let done = tokio::select! {
        biased;
        (done, at, _) = select_all(tries.iter_mut()) => {
          drop(tries.remove(at));
          done
        }
        () = &mut another => break,
      };
      match done {
        Err(error) if !tries.is_empty() && !last_word(&error) => {}
        done => {
          tries.clear();
          return done;
        }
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

  /// Each try as (ms until it ends, how), another due after 50 ms: what came of it, how many were begun and the most at once.
  async fn run(plan: &[(u64, Told)]) -> (Told, usize, usize) {
    struct Stands<'a>(&'a Cell<usize>);
    impl Drop for Stands<'_> {
      fn drop(&mut self) {
        self.0.set(self.0.get() - 1);
      }
    }
    let (begun, now, most) = (Cell::new(0), Cell::new(0), Cell::new(0));
    let begin = || -> One {
      let (ms, told) = plan[begun.replace(begun.get() + 1)];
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
    let said = first(&mut Vec::new(), begin, |why| *why == "refused", due).await;
    assert_eq!(now.get(), 0);
    (said, begun.get(), most.get())
  }

  #[tokio::test]
  async fn a_later_try_gets_through_beside_one_that_hangs() {
    assert_eq!(run(&[(60_000, Ok(0)), (60_000, Ok(1)), (10, Ok(2))]).await, (Ok(2), 3, 2));
  }

  #[tokio::test]
  async fn the_first_is_never_let_go_for_a_later_one() {
    let hangs = (60_000, Ok(1));
    assert_eq!(run(&[(330, Ok(0)), hangs, hangs, hangs, hangs, hangs, hangs, hangs, hangs, hangs]).await.0, Ok(0));
  }

  #[tokio::test]
  async fn one_that_fails_leaves_the_other_and_the_hubs_own_no_ends_both() {
    assert_eq!(run(&[(80, Ok(0)), (10, Err("lost"))]).await, (Ok(0), 2, 2));
    assert_eq!(run(&[(60_000, Ok(0)), (10, Err("refused"))]).await, (Err("refused"), 2, 2));
    assert_eq!(run(&[(10, Err("lost"))]).await, (Err("lost"), 1, 1));
  }
}
