//! Для тестов: временные папки и HTTP-сервер на 127.0.0.1, который отвечает заранее заданными ответами.

use std::{
    fs,
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

/// Пустая папка, новая при каждом вызове. Не в общей временной папке системы: туда пишут и другие пользователи.
pub fn temp_dir(name: &str) -> PathBuf {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/test-tmp");
    fs::create_dir_all(&root).unwrap();
    let mut id = [0u8; 8];
    getrandom::fill(&mut id).unwrap();
    let dir = root.join(format!("{name}-{}", crate::engine::hex(&id)));
    fs::create_dir_all(&dir).unwrap();
    dir
}

pub struct Server {
    /// http://127.0.0.1:PORT
    pub base: String,
    paths: Arc<Mutex<Vec<String>>>,
}

impl Server {
    /// Что запрашивали, по порядку.
    pub fn paths(&self) -> Vec<String> {
        self.paths.lock().unwrap().clone()
    }
}

pub fn response(status: u16, body: &[u8]) -> Vec<u8> {
    let mut out = format!(
        "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    )
    .into_bytes();
    out.extend_from_slice(body);
    out
}

/// Ответ без заявленной длины: так сервер может прислать больше или меньше обещанного.
pub fn chunked(body: &[u8]) -> Vec<u8> {
    let mut out = format!(
        "HTTP/1.1 200 X\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n{:x}\r\n",
        body.len()
    )
    .into_bytes();
    out.extend_from_slice(body);
    out.extend_from_slice(b"\r\n0\r\n\r\n");
    out
}

/// Сервер отдаёт ответы по одному на соединение и завершается вместе с последним.
pub fn serve(answers: Vec<Vec<u8>>) -> Server {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let paths = Arc::new(Mutex::new(vec![]));
    let seen = paths.clone();
    std::thread::spawn(move || {
        for answer in answers {
            let (stream, _) = listener.accept().unwrap();
            let mut lines = BufReader::new(&stream).lines().map_while(Result::ok);
            let first = lines.next().unwrap_or_default();
            // Запросы без тела: заголовки кончаются пустой строкой.
            lines.by_ref().take_while(|l| !l.is_empty()).for_each(drop);
            seen.lock()
                .unwrap()
                .push(first.split(' ').nth(1).unwrap_or("").to_string());
            // Клиент мог закрыть соединение раньше: слишком большой ответ он не дочитывает.
            let _ = (&stream).write_all(&answer);
        }
    });
    Server { base, paths }
}

pub fn block<T>(f: impl std::future::Future<Output = T>) -> T {
    crate::net::ensure_crypto();
    tauri::async_runtime::block_on(f)
}

pub fn client() -> reqwest::Client {
    crate::net::ensure_crypto();
    reqwest::Client::builder().no_proxy().build().unwrap()
}
