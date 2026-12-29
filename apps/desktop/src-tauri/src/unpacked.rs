/// What the hub says on the line all day comes packed in one running stream, each word with a line break behind it: a fifth of
/// the bytes (src/packed-line.ts). A line that asks for none, or a hub that knows of none, says it as text.
use flate2::{Decompress, FlushDecompress};
use std::sync::atomic::{AtomicBool, Ordering};
use tokio_tungstenite::tungstenite::Utf8Bytes;

/// As long as one message may be that comes as text.
const LONGEST: usize = 64 << 20;
/// Read wrong once, the next lines are asked for as text: a stream that cannot be read would end each of them.
static BROKEN: AtomicBool = AtomicBool::new(false);

pub struct Unpacked {
  stream: Decompress,
  begun: Vec<u8>,
}

impl Unpacked {
  pub fn new() -> Self {
    Self { stream: Decompress::new(false), begun: Vec::new() }
  }

  pub fn wanted() -> bool {
    !BROKEN.load(Ordering::Relaxed)
  }

  /// The words that are whole with this piece of the stream.
  pub fn words(&mut self, packed: &[u8]) -> Result<Vec<Utf8Bytes>, String> {
    self.read(packed).inspect_err(|_| BROKEN.store(true, Ordering::Relaxed))
  }

  fn read(&mut self, mut packed: &[u8]) -> Result<Vec<Utf8Bytes>, String> {
    let from = self.begun.len();
    loop {
      self.begun.reserve(packed.len() * 4 + 1024);
      let (read, had) = (self.stream.total_in(), self.begun.len());
      self.stream.decompress_vec(packed, &mut self.begun, FlushDecompress::Sync).map_err(|error| error.to_string())?;
      packed = &packed[(self.stream.total_in() - read) as usize..];
      if self.begun.len() > LONGEST {
        return Err("a word longer than any".into());
      }
      // Room left over: it had no more to give.
      if packed.is_empty() && self.begun.len() < self.begun.capacity() {
        break;
      }
      if self.stream.total_in() == read && self.begun.len() == had {
        return Err("a stream that ended".into());
      }
    }
    let Some(end) = self.begun[from..].iter().rposition(|byte| *byte == b'\n') else { return Ok(Vec::new()) };
    let rest = self.begun.split_off(from + end + 1);
    let whole = std::mem::replace(&mut self.begun, rest);
    whole[..whole.len() - 1].split(|byte| *byte == b'\n').map(|word| std::str::from_utf8(word).map(Utf8Bytes::from).map_err(|error| error.to_string())).collect()
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use flate2::{Compress, Compression, FlushCompress};

  fn packed(stream: &mut Compress, words: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(words.len() * 2 + 1024);
    stream.compress_vec(words.as_bytes(), &mut out, FlushCompress::Sync).unwrap();
    out
  }

  #[test]
  fn each_word_is_given_out_once_and_whole_however_the_bytes_are_cut() {
    let words: Vec<String> = (0..60).map(|n| format!(r#"{{"s":{n},"t":"MESSAGE_CREATE","d":{{"content":"Low water ✓ {}"}}}}"#, "tide ".repeat(n * 40))).collect();
    for cut in [1, 7, 100, 100_000] {
      let (mut hub, mut app, mut heard) = (Compress::new(Compression::default(), false), Unpacked::new(), Vec::new());
      for word in &words {
        for piece in packed(&mut hub, &format!("{word}\n")).chunks(cut) {
          heard.extend(app.words(piece).unwrap().into_iter().map(|word| word.to_string()));
        }
        // Nothing waits for the word after it.
        assert_eq!(heard.last(), Some(word));
      }
      assert_eq!(heard, words);
    }
  }

  #[test]
  fn many_words_in_one_piece_come_in_their_order() {
    let (mut hub, mut app) = (Compress::new(Compression::default(), false), Unpacked::new());
    assert_eq!(app.words(&packed(&mut hub, "one\ntwo\nthr")).unwrap(), ["one", "two"]);
    assert_eq!(app.words(&packed(&mut hub, "ee\n")).unwrap(), ["three"]);
  }

  #[test]
  fn what_is_no_stream_ends_the_line_and_the_next_is_asked_for_as_text() {
    assert!(Unpacked::new().words(&[0xff; 40]).is_err());
    assert!(!Unpacked::wanted());
    let mut stream = Compress::new(Compression::default(), false);
    let mut over = Vec::with_capacity(200);
    stream.compress_vec(b"one\n", &mut over, FlushCompress::Finish).unwrap();
    over.extend(b"more");
    assert!(Unpacked::new().read(&over).is_err());
  }

  // As Node's zlib packs it for the hub: two words, the second told by the first.
  #[test]
  fn the_hubs_own_stream_is_read() {
    let mut app = Unpacked::new();
    assert_eq!(app.words(&hex(ONE)).unwrap(), [r#"{"s":1,"t":"PRESENCE_UPDATE","d":{}}"#]);
    assert_eq!(app.words(&hex(TWO)).unwrap(), [r#"{"s":2,"t":"PRESENCE_UPDATE","d":{}}"#]);
  }

  fn hex(text: &str) -> Vec<u8> {
    (0..text.len()).step_by(2).map(|at| u8::from_str_radix(&text[at..at + 2], 16).unwrap()).collect()
  }
  const ONE: &str = "aa562a56b232d4512a51b2520a08720d76f573768d0f0d70710c7155d2514a51b2aaaeade502000000ffff";
  const TWO: &str = "aa06293222a008000000ffff";
}
