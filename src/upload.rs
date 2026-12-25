use super::{App, Code, HeaderMap, Json, State, Value, header, json, session};
use axum::{body::{Body, to_bytes}, extract::Request};
use std::{path::{Path, PathBuf}, time::{Duration, Instant}};
use tokio::{fs, io::AsyncWriteExt, time::timeout};
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

pub const MAX_BYTES: usize = 64 * 1024 * 1024;

// Yalnız tek dosya adı kabul edilir. Sunucu hiçbir istemci dizin yolunu kullanmaz.
fn filename(encoded: &str) -> Option<String> {
    if encoded.is_empty() || encoded.len() > 900 { return None; }
    let mut decoded = Vec::new();
    let mut bytes = encoded.bytes();
    while let Some(b) = bytes.next() {
        if b == b'%' {
            let a = (bytes.next()? as char).to_digit(16)?;
            let c = (bytes.next()? as char).to_digit(16)?;
            decoded.push((a * 16 + c) as u8);
        } else { decoded.push(b); }
    }
    let name = String::from_utf8(decoded).ok()?;
    if name.is_empty() || name.len() > 200 || name.starts_with('.') || name.trim() != name
        || name.chars().any(|c| c.is_control() || matches!(c, '/' | '\\' | ':' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')) { return None; }
    Some(name)
}
struct Partial(PathBuf);
impl Drop for Partial {
    fn drop(&mut self) { let _ = std::fs::remove_file(&self.0); }
}

// Geçici dosya özel izinli. Tamamlanmadan görünür dosya adı oluşmaz; hard_link mevcut dosyayı asla ezmez.
async fn save_file(dir: &Path, name: &str, bytes: &[u8], permit: impl Fn() -> bool) -> Result<String, Code> {
    let meta = fs::metadata(dir).await.map_err(|_| Code::SERVICE_UNAVAILABLE)?;
    if !meta.is_dir() { return Err(Code::SERVICE_UNAVAILABLE); }
    let tmp = dir.join(format!(".remote-screen-upload-{:032x}.part", rand::random::<u128>()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)] { options.mode(0o600); }
    let mut file = options.open(&tmp).await.map_err(|_| Code::INSUFFICIENT_STORAGE)?;
    let _partial = Partial(tmp.clone());
    file.write_all(bytes).await.map_err(|_| Code::INSUFFICIENT_STORAGE)?;
    file.sync_all().await.map_err(|_| Code::INSUFFICIENT_STORAGE)?;
    drop(file);
    #[cfg(unix)] { fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600)).await.map_err(|_| Code::INSUFFICIENT_STORAGE)?; }
    let path=Path::new(name);
    let stem=path.file_stem().and_then(|v|v.to_str()).unwrap_or(name);
    let ext=path.extension().and_then(|v|v.to_str()).filter(|v| !v.is_empty());
    for i in 1..=999 {
        if !permit() { return Err(Code::UNAUTHORIZED); }
        let candidate=if i==1 {name.to_string()} else if let Some(ext)=ext {format!("{stem} ({i}).{ext}")} else {format!("{stem} ({i})")};
        match std::fs::hard_link(&tmp, dir.join(&candidate)) {
            Ok(()) => return Ok(candidate),
            Err(e) if e.kind()==std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => return Err(Code::INSUFFICIENT_STORAGE),
        }
    }
    Err(Code::CONFLICT)
}

pub async fn receive(State(app): State<App>, h: HeaderMap, req: Request<Body>) -> Result<Json<Value>, Code> {
    let s=session(&app,&h)?;
    let name=filename(header(&h,"x-remote-filename")).ok_or(Code::BAD_REQUEST)?;
    if header(&h,"content-type")!="application/octet-stream" {return Err(Code::UNSUPPORTED_MEDIA_TYPE);}
    if let Some(value) = h.get("content-length") {
        let length=value.to_str().ok().and_then(|v|v.parse::<usize>().ok()).ok_or(Code::BAD_REQUEST)?;
        if length>MAX_BYTES {return Err(Code::PAYLOAD_TOO_LARGE);}
    }
    let _permit=s.upload.try_acquire().map_err(|_|Code::TOO_MANY_REQUESTS)?;
    let dir=std::env::var_os("HOME").map(PathBuf::from).ok_or(Code::SERVICE_UNAVAILABLE)?.join("Desktop");
    // Yetki kontrolünden önce yükleme gövdesi belleğe alınmaz; tek sınırlı dosya kabul edilir.
    let bytes=tokio::select! {
        _=s.expired()=>return Err(Code::UNAUTHORIZED),
        result=timeout(Duration::from_secs(180),to_bytes(req.into_body(),MAX_BYTES))=>result.map_err(|_|Code::REQUEST_TIMEOUT)?.map_err(|_|Code::PAYLOAD_TOO_LARGE)?
    };
    let saved=save_file(&dir,&name,&bytes,||s.valid()).await?;
    *s.active.lock().unwrap()=Instant::now();
    Ok(Json(json!({"name":saved,"bytes":bytes.len()})))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn safe_names() {
        assert_eq!(filename("Ekran%20g%C3%B6r%C3%BCnt%C3%BCs%C3%BC.png").as_deref(),Some("Ekran görüntüsü.png"));
        for bad in ["", ".", "..", "..%2Fsecret", "a%2Fb", "a%5Cb", "a%3Ab", "%00x", "%ZZ", "%FF", ".hidden", "x%0A"] {assert_eq!(filename(bad),None);}
    }
    #[tokio::test]
    async fn save_preserves_bytes_and_never_overwrites() {
        let dir=std::env::temp_dir().join(format!("rs-upload-test-{:032x}",rand::random::<u128>()));
        fs::create_dir(&dir).await.unwrap();
        assert_eq!(save_file(&dir,"foto.png",b"original",||true).await.unwrap(),"foto.png");
        assert_eq!(save_file(&dir,"foto.png",b"second",||true).await.unwrap(),"foto (2).png");
        assert_eq!(fs::read(dir.join("foto.png")).await.unwrap(),b"original");
        assert_eq!(fs::read(dir.join("foto (2).png")).await.unwrap(),b"second");
        assert_eq!(save_file(&dir,"never.txt",b"denied",||false).await.unwrap_err(),Code::UNAUTHORIZED);
        assert_eq!(fs::read_dir(&dir).await.unwrap().next_entry().await.unwrap().is_some(),true);
        assert!(!dir.join("never.txt").exists());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(),2);
        fs::remove_dir_all(&dir).await.unwrap();
    }
}
