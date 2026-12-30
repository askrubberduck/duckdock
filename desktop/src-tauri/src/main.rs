// Thin shell: starts the bundled `duckdock serve` (Contents/MacOS/duckdock), hands its endpoint to the
// webview, and stops it on exit. If this process dies (even kill -9) serve sees stdin EOF and exits.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use std::borrow::Cow;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItem, MenuItemKind, HELP_SUBMENU_ID};
use tauri::{webview::PageLoadEvent, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

mod clipboard;
mod notes;

const STARTUP: Duration = Duration::from_secs(15);
// serve dying again within UP of its start, or not starting, is a crash loop: restarts wait 1, 2, 4, 8, 16 s, and after
// RETRIES of them the window shows why instead of reloading forever.
const UP: Duration = Duration::from_secs(60);
const RETRIES: u32 = 5;

// Ok(serve's endpoint line: {"port","token"}) or why it did not start.
struct Endpoint(Mutex<Result<String, String>>);
struct Sidecar(Mutex<Option<Child>>);

#[tauri::command]
fn endpoint(state: tauri::State<Endpoint>) -> Result<String, String> {
    state.0.lock().unwrap().clone()
}

// UI: invoke("notify", { title, body, key? }) — approval_request / turn_end while unfocused. A click on one with a key
// opens its chat (notes.rs), also after the app restarted.
#[tauri::command]
fn notify(title: String, body: String, key: Option<String>) {
    notes::show(&title, &body, key.as_deref().unwrap_or(""));
}

// UI: invoke("badge", { n }) — the Dock icon's count of chats waiting for the user; 0 clears it.
#[tauri::command]
fn badge(window: tauri::Window, n: i64) -> Result<(), String> {
    window.set_badge_count((n > 0).then_some(n)).map_err(|e| e.to_string())
}

// UI: invoke("relaunch") — after brew upgraded the app: serve stopped first (taken out, so the watcher does not start
// it again), then the new app's binary at the same path.
#[tauri::command]
fn relaunch(app: tauri::AppHandle) {
    if let Some(mut c) = app.state::<Sidecar>().0.lock().unwrap().take() { stop(&mut c); }
    app.restart();
}

// The line of serve's stderr that says why it died: Bun prints a stack and its version after "SQLiteError: …".
fn is_error(line: &str) -> bool {
    line.split_once(": ").is_some_and(|(k, _)| !k.contains(char::is_whitespace) && k.to_ascii_lowercase().ends_with("error"))
}

fn start() -> (Option<Child>, Result<String, String>) {
    let bin = std::env::current_exe().map(|e| e.with_file_name("duckdock")).unwrap_or_default();
    // stdin stays a pipe we own: EOF on it is serve's signal to quit.
    let mut child = match Command::new(&bin).arg("serve").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn() {
        Ok(c) => c,
        Err(e) => return (None, Err(format!("cannot start {}: {e}", bin.display()))),
    };
    let (tx, rx) = mpsc::channel();
    let stdout = child.stdout.take().unwrap();
    std::thread::spawn(move || {
        // the endpoint is the first JSON line with a port (a stray line before it is only logged); keep draining
        // after it so serve never writes into a closed pipe
        let mut found = false;
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if !found && serde_json::from_str::<serde_json::Value>(&line).is_ok_and(|v| v.get("port").is_some()) {
                found = true;
                let _ = tx.send(line);
            } else {
                eprintln!("serve: {line}");
            }
        }
    });
    let (err_tx, err_rx) = mpsc::channel();
    let mut stderr = BufReader::new(child.stderr.take().unwrap());
    std::thread::spawn(move || {
        // to its end, whatever the bytes: serve must never write into a closed pipe
        let (mut buf, mut last) = (Vec::new(), String::new());
        while stderr.read_until(b'\n', &mut buf).is_ok_and(|n| n > 0) {
            let line = String::from_utf8_lossy(&buf).trim_end().to_string();
            let _ = writeln!(std::io::stderr(), "{line}"); // eprintln! would panic without a stderr, and end the read
            if !line.is_empty() && (is_error(&line) || !is_error(&last)) { last = line; }
            buf.clear();
        }
        let _ = err_tx.send(last);
    });
    match rx.recv_timeout(STARTUP) {
        Ok(line) => (Some(child), Ok(line)),
        Err(e) => {
            let _ = child.kill();
            let status = child.wait().map(|s| s.to_string()).unwrap_or_default();
            let why = if e == mpsc::RecvTimeoutError::Timeout { format!("no endpoint within {}s", STARTUP.as_secs()) } else { status };
            // a child of serve can hold the pipe open: do not wait for its end
            let said = err_rx.recv_timeout(Duration::from_millis(500)).unwrap_or_default();
            let said = if said.is_empty() { said } else { format!("\n{said}") };
            (None, Err(format!("duckdock serve failed to start ({why}); run {} serve in a terminal to see more{said}", bin.display())))
        }
    }
}

fn stop(child: &mut Child) {
    drop(child.stdin.take()); // graceful: serve closes PTYs and ssh bridges on EOF
    let end = Instant::now() + Duration::from_secs(3);
    while Instant::now() < end {
        if let Ok(Some(_)) = child.try_wait() { return; }
        std::thread::sleep(Duration::from_millis(50));
    }
    let _ = child.kill();
    let _ = child.wait();
}

// About: the name, by askrubberduck, then the version. The native panel puts nothing between the name and the version,
// so it is a window of our own, served by the ddabout protocol.
fn about(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("about") { let _ = w.set_focus(); return; }
    let url = WebviewUrl::CustomProtocol("ddabout://localhost/".parse().unwrap());
    let _ = WebviewWindowBuilder::new(app, "about", url)
        .title("")
        .inner_size(285.0, 190.0)
        .resizable(false)
        .minimizable(false)
        .maximizable(false)
        .center()
        .build();
}

fn main() {
    tauri::Builder::default()
        .register_uri_scheme_protocol("ddabout", |ctx, req| {
            let (mime, body): (&str, Cow<'static, [u8]>) = if req.uri().path() == "/icon.png" {
                ("image/png", include_bytes!("../icons/128x128@2x.png").as_slice().into())
            } else {
                let (v, c) = (ctx.app_handle().package_info().version.to_string(), env!("DD_COMMIT"));
                let v = if c.is_empty() { format!("Version {v}") } else { format!("Version {v} ({c})") };
                ("text/html", include_str!("about.html").replace("{{version}}", &v).into_bytes().into())
            };
            tauri::http::Response::builder().header("Content-Type", mime).body(body).unwrap()
        })
        .setup(|app| {
            // The default menu, its About ours, with Check for Updates… after it: the page runs its check (window.ddMenu,
            // main.tsx).
            let menu = Menu::default(app.handle())?;
            if let Some(MenuItemKind::Submenu(m)) = menu.items()?.into_iter().next() {
                m.remove_at(0)?;
                m.insert(&MenuItem::with_id(app, "about", "About duckdock", true, None::<&str>)?, 0)?;
                m.insert(&MenuItem::with_id(app, "check-update", "Check for Updates…", true, None::<&str>)?, 1)?;
            }
            // Help: the page opens each one on GitHub (client/feedback.ts)
            if let Some(MenuItemKind::Submenu(m)) = menu.get(HELP_SUBMENU_ID) {
                for (id, text) in [
                    ("feedback-bug", "Report a Bug…"),
                    ("feedback-idea", "Suggest an Idea…"),
                    ("feedback-question", "Ask a Question…"),
                ] {
                    m.append(&MenuItem::with_id(app, id, text, true, None::<&str>)?)?;
                }
            }
            app.set_menu(menu)?;
            notes::init(app.handle().clone());
            let (child, ep) = start();
            if let Err(e) = &ep { eprintln!("{e}"); }
            let mut failed = ep.is_err();
            app.manage(Endpoint(Mutex::new(ep)));
            app.manage(Sidecar(Mutex::new(child)));
            // serve did not start, or died under us (crash, kill): start a new one and reload, so the UI fetches the new
            // endpoint (the composer's draft survives in localStorage). On app exit the child is taken out first, so
            // this never restarts during shutdown.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let (mut since, mut quick) = (Instant::now(), 0u32);
                loop {
                    std::thread::sleep(Duration::from_secs(1));
                    let dead = match handle.state::<Sidecar>().0.lock().unwrap().as_mut() {
                        Some(c) => matches!(c.try_wait(), Ok(Some(_))),
                        None => failed,
                    };
                    if !dead { continue; }
                    quick = if since.elapsed() < UP { quick + 1 } else { 1 };
                    let give_up = quick > RETRIES;
                    let ep = if give_up {
                        if let Some(mut c) = handle.state::<Sidecar>().0.lock().unwrap().take() { let _ = c.wait(); }
                        match &*handle.state::<Endpoint>().0.lock().unwrap() {
                            Err(e) if failed => Err(format!("{e}\n\nduckdock stopped trying after {RETRIES} restarts. Quit and reopen the app.")),
                            _ => Err(format!("duckdock serve keeps exiting ({RETRIES} restarts within {}s each); quit and reopen the app, or run duckdock serve in a terminal to see why", UP.as_secs())),
                        }
                    } else {
                        eprintln!("duckdock serve exited; restarting in {}s", 1 << (quick - 1));
                        std::thread::sleep(Duration::from_secs(1 << (quick - 1)));
                        let (child, ep) = start();
                        *handle.state::<Sidecar>().0.lock().unwrap() = child;
                        since = Instant::now();
                        failed = ep.is_err();
                        ep
                    };
                    if let Err(e) = &ep { eprintln!("{e}"); }
                    *handle.state::<Endpoint>().0.lock().unwrap() = ep;
                    // a failed start shows its reason on the reloaded page (on_page_load)
                    if let Some(w) = handle.get_webview_window("main") { let _ = w.eval("location.reload()"); }
                    if give_up { break; }
                }
            });
            Ok(())
        })
        .on_page_load(|webview, payload| {
            // a failed start shows its reason instead of a UI waiting forever
            if payload.event() != PageLoadEvent::Finished || webview.label() != "main" { return; }
            notes::loaded(webview);
            // src/app/main.tsx ddFull: a reload in full screen starts with the window buttons' room
            if webview.window().is_fullscreen().unwrap_or(false) { let _ = webview.eval("window.ddFull?.(true)"); }
            // with the unsent draft (src/app/drafts.ts KEY) below it, to copy
            if let Some(Err(e)) = webview.try_state::<Endpoint>().map(|s| s.0.lock().unwrap().clone()) {
                let js = format!("document.body.innerHTML='<pre style=\"padding:2em;white-space:pre-wrap\"></pre><pre style=\"padding:0 2em;white-space:pre-wrap;opacity:.7\"></pre>';document.body.firstChild.textContent={};var d='';try{{d=JSON.parse(localStorage.getItem('duckdock.draft')).text||''}}catch(x){{}}if(d)document.body.lastChild.textContent='Unsent draft:\\n'+d;", serde_json::to_string(&e).unwrap());
                let _ = webview.eval(js);
            }
        })
        // Full screen hides the window buttons. tao emits Resized after it enters or leaves full screen, even at the
        // same size, so a window that already filled the screen changes too.
        .on_window_event(|w, e| {
            static FULL: AtomicBool = AtomicBool::new(false);
            if let tauri::WindowEvent::Resized(_) = e {
                let full = w.is_fullscreen().unwrap_or(false);
                if FULL.swap(full, Ordering::Relaxed) != full {
                    if let Some(v) = w.get_webview_window(w.label()) { let _ = v.eval(format!("window.ddFull?.({full})")); }
                }
            }
        })
        .on_menu_event(|app, e| {
            if e.id() == "about" { about(app); }
            let id = e.id().as_ref();
            if id == "check-update" || id.starts_with("feedback-") {
                if let Some(w) = app.get_webview_window("main") { let _ = w.eval(format!("window.ddMenu?.('{id}')")); }
            }
        })
        .invoke_handler(tauri::generate_handler![
            endpoint, notify, badge, relaunch, clipboard::clipboard_kind, clipboard::clipboard_write
        ])
        .build(tauri::generate_context!())
        .expect("tauri build")
        .run(|app, ev| {
            if let RunEvent::Exit = ev {
                if let Some(mut c) = app.state::<Sidecar>().0.lock().unwrap().take() { stop(&mut c); }
            }
        });
}
