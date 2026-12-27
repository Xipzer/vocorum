// The road between two Vocorums: iroh over one relay, as WebAssembly. No lookup, nothing published, no other way than that relay.
// Whoever knocks is known by its key alone; what it may do is decided outside of this.
use std::{
    cell::{Cell, RefCell},
    future::{Future, poll_fn},
    pin::pin,
    task::{Poll, Waker},
    time::Duration,
};

use iroh::{
    Endpoint, EndpointAddr, EndpointId, RelayMap, RelayMode, RelayProtocolVersion, RelayUrl, SecretKey,
    endpoint::{Connection, Incoming, QuicTransportConfig, RecvStream, SendStream, VarInt, presets},
};
use wasm_bindgen::prelude::*;

// Anybody at the relay can read this one word out of the first packet, so it names nothing.
const ALPN: &[u8] = b"0";

fn no<E: std::fmt::Display>(e: E) -> JsError {
    JsError::new(&e.to_string())
}
fn key(b: &[u8]) -> Result<[u8; 32], JsError> {
    b.try_into().map_err(|_| JsError::new("32 bytes"))
}
fn hex(id: EndpointId) -> String {
    id.as_bytes().iter().map(|b| format!("{b:02x}")).collect()
}

#[wasm_bindgen]
pub struct Road {
    end: Endpoint,
    relay: RelayUrl,
}

#[wasm_bindgen]
pub async fn bind(secret: Vec<u8>, relay: String) -> Result<Road, JsError> {
    let relay: RelayUrl = relay.parse().map_err(no)?;
    // Few streams and small windows: a stranger can make it keep little. A call holds one stream open for as long as it lasts.
    let quic = QuicTransportConfig::builder()
        .max_concurrent_bidi_streams(VarInt::from_u32(16))
        .max_concurrent_uni_streams(VarInt::from_u32(0))
        .datagram_receive_buffer_size(None)
        .receive_window(VarInt::from_u32(1_000_000))
        .stream_receive_window(VarInt::from_u32(800_000))
        .keep_alive_interval(Duration::from_secs(15))
        .max_idle_timeout(Some(VarInt::from_u32(45_000).into()))
        .build();
    let end = Endpoint::builder(presets::Minimal)
        .secret_key(SecretKey::from_bytes(&key(&secret)?))
        .relay_mode(RelayMode::Custom(RelayMap::from(relay.clone())))
        .clear_address_lookup()
        // From 3 on what is signed for the relay counts at that relay alone.
        .min_relay_protocol_version(RelayProtocolVersion::V3)
        .alpns(vec![ALPN.to_vec()])
        .transport_config(quic)
        .bind()
        .await
        .map_err(no)?;
    Ok(Road { end, relay })
}

#[wasm_bindgen]
impl Road {
    #[wasm_bindgen(getter)]
    pub fn id(&self) -> String {
        hex(self.end.id())
    }
    pub async fn online(&self) {
        self.end.online().await
    }
    pub async fn next(&self) -> Option<Knock> {
        let knock = self.end.accept().await?;
        Some(Knock(RefCell::new(Some(knock))))
    }
    pub async fn dial(&self, to: Vec<u8>) -> Result<Line, JsError> {
        let id = EndpointId::from_bytes(&key(&to)?).map_err(no)?;
        let to = EndpointAddr::new(id).with_relay_url(self.relay.clone());
        Ok(Line(self.end.connect(to, ALPN).await.map_err(no)?))
    }
}

#[wasm_bindgen]
pub struct Knock(RefCell<Option<Incoming>>);

#[wasm_bindgen]
impl Knock {
    pub fn refuse(&self) {
        if let Some(knock) = self.0.take() {
            knock.refuse()
        }
    }
    pub async fn accept(&self) -> Result<Line, JsError> {
        let knock = self.0.take().ok_or_else(|| JsError::new("taken"))?;
        Ok(Line(knock.accept().map_err(no)?.await.map_err(no)?))
    }
}

#[wasm_bindgen]
pub struct Line(Connection);

#[wasm_bindgen]
impl Line {
    #[wasm_bindgen(getter)]
    pub fn peer(&self) -> String {
        hex(self.0.remote_id())
    }
    /// The next stream the other side opens, or nothing once the line is closed.
    pub async fn next(&self) -> Option<Stream> {
        let (send, recv) = self.0.accept_bi().await.ok()?;
        Some(Stream::new(send, recv))
    }
    /// The other side hears of it with the first bytes that are written.
    pub async fn open(&self) -> Result<Stream, JsError> {
        let (send, recv) = self.0.open_bi().await.map_err(no)?;
        Ok(Stream::new(send, recv))
    }
    pub async fn closed(&self) {
        self.0.closed().await;
    }
    pub fn close(&self, why: String) {
        self.0.close(VarInt::from_u32(0), why.as_bytes())
    }
}

const SEND: usize = 0;
const RECV: usize = 1;

/// Both ways at once. Each way is used by one at a time: a second one that comes meanwhile gets an error. A half that is let go
/// would look whole to the other side, so whatever goes wrong, and whatever is dropped before its end, is cut.
#[wasm_bindgen]
pub struct Stream {
    send: RefCell<Option<SendStream>>,
    recv: RefCell<Option<RecvStream>>,
    cut: Cell<bool>,
    waits: [Cell<Option<Waker>>; 2],
}

impl Stream {
    fn new(send: SendStream, recv: RecvStream) -> Self {
        Self { send: RefCell::new(Some(send)), recv: RefCell::new(Some(recv)), cut: Cell::new(false), waits: Default::default() }
    }
    /// The work, or nothing once the stream is cut.
    async fn unless_cut<T>(&self, way: usize, work: impl Future<Output = T>) -> Option<T> {
        let mut work = pin!(work);
        poll_fn(|cx| {
            if self.cut.get() {
                return Poll::Ready(None);
            }
            if let Poll::Ready(done) = work.as_mut().poll(cx) {
                return Poll::Ready(Some(done));
            }
            self.waits[way].set(Some(cx.waker().clone()));
            Poll::Pending
        })
        .await
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        self.cut()
    }
}

fn unsent(mut send: SendStream) {
    // An error says that it has ended already.
    let _ = send.reset(VarInt::from_u32(0));
}
fn unread(mut recv: RecvStream) {
    let _ = recv.stop(VarInt::from_u32(0));
}

#[wasm_bindgen]
impl Stream {
    pub async fn write(&self, what: Vec<u8>) -> Result<(), JsError> {
        let mut send = self.send.take().ok_or_else(|| JsError::new("busy or ended"))?;
        match self.unless_cut(SEND, send.write_all(&what)).await {
            Some(Ok(())) => {
                self.send.replace(Some(send));
                Ok(())
            }
            other => {
                unsent(send);
                self.cut();
                Err(other.map_or_else(|| JsError::new("cut"), |r| no(r.unwrap_err())))
            }
        }
    }
    /// Nothing more is written. What was, still arrives.
    pub fn end(&self) -> Result<(), JsError> {
        let mut send = self.send.take().ok_or_else(|| JsError::new("busy or ended"))?;
        send.finish().map_err(no)
    }
    /// Gives it up, both ways, also while something is written or read: the other side gets an error, not an end.
    pub fn cut(&self) {
        self.cut.set(true);
        for wait in &self.waits {
            if let Some(wait) = wait.take() {
                wait.wake()
            }
        }
        if let Some(send) = self.send.take() {
            unsent(send)
        }
        if let Some(recv) = self.recv.take() {
            unread(recv)
        }
    }
    /// What has come, at most 16 KB of it, or nothing once the other side has ended.
    pub async fn some(&self) -> Result<Option<Vec<u8>>, JsError> {
        let mut recv = self.recv.take().ok_or_else(|| JsError::new("busy or ended"))?;
        let mut part = vec![0; 16 * 1024];
        match self.unless_cut(RECV, recv.read(&mut part)).await {
            Some(Ok(Some(n))) => {
                self.recv.replace(Some(recv));
                part.truncate(n);
                Ok(Some(part))
            }
            Some(Ok(None)) => Ok(None),
            other => {
                unread(recv);
                self.cut();
                Err(other.map_or_else(|| JsError::new("cut"), |r| no(r.unwrap_err())))
            }
        }
    }
    /// All until the other side has ended, and an error above `max`.
    pub async fn all(&self, max: usize) -> Result<Vec<u8>, JsError> {
        let mut recv = self.recv.take().ok_or_else(|| JsError::new("busy or ended"))?;
        match self.unless_cut(RECV, recv.read_to_end(max)).await {
            Some(Ok(all)) => Ok(all),
            other => {
                unread(recv);
                self.cut();
                Err(other.map_or_else(|| JsError::new("cut"), |r| no(r.unwrap_err())))
            }
        }
    }
}
