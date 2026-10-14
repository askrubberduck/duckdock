// Thin shell: starts the bundled `duckdock serve` (Contents/MacOS/duckdock), hands its endpoint to the
// webview, and stops it on exit. If this process dies (even kill -9) serve sees stdin EOF and exits.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};
use tauri::{webview::PageLoadEvent, Manager, RunEvent};
use tauri_plugin_notification::NotificationExt;

const STARTUP: Duration = Duration::from_secs(15);

// Ok(serve's first stdout line: {"port","token"}) or why it did not start.
struct Endpoint(Mutex<Result<String, String>>);
struct Sidecar(Mutex<Option<Child>>);

#[tauri::command]
fn endpoint(state: tauri::State<Endpoint>) -> Result<String, String> {
    state.0.lock().unwrap().clone()
}

// UI: invoke("notify", { title, body }) — approval_request / turn_end while unfocused.
#[tauri::command]
fn notify(app: tauri::AppHandle, title: String, body: String) -> Result<(), String> {
    app.notification().builder().title(title).body(body).show().map_err(|e| e.to_string())
}

fn start() -> (Option<Child>, Result<String, String>) {
    let bin = std::env::current_exe().map(|e| e.with_file_name("duckdock")).unwrap_or_default();
    // stdin stays a pipe we own: EOF on it is serve's signal to quit.
    let mut child = match Command::new(&bin).arg("serve").stdin(Stdio::piped()).stdout(Stdio::piped()).spawn() {
        Ok(c) => c,
        Err(e) => return (None, Err(format!("cannot start {}: {e}", bin.display()))),
    };
    let (tx, rx) = mpsc::channel();
    let stdout = child.stdout.take().unwrap();
    std::thread::spawn(move || {
        // keep draining after the endpoint line so serve never writes into a closed pipe
        for (i, line) in BufReader::new(stdout).lines().map_while(Result::ok).enumerate() {
            if i == 0 { let _ = tx.send(line); } else { eprintln!("serve: {line}"); }
        }
    });
    match rx.recv_timeout(STARTUP) {
        Ok(line) => (Some(child), Ok(line)),
        Err(e) => {
            let _ = child.kill();
            let status = child.wait().map(|s| s.to_string()).unwrap_or_default();
            let why = if e == mpsc::RecvTimeoutError::Timeout { format!("no endpoint within {}s", STARTUP.as_secs()) } else { status };
            (None, Err(format!("duckdock serve failed to start ({why}); run {} serve in a terminal to see why", bin.display())))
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

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let (child, ep) = start();
            if let Err(e) = &ep { eprintln!("{e}"); }
            app.manage(Endpoint(Mutex::new(ep)));
            app.manage(Sidecar(Mutex::new(child)));
            // serve died under us (crash, kill): start a new one and reload, so the UI fetches the new endpoint.
            // On app exit the child is taken out first, so this never restarts during shutdown.
            let handle = app.handle().clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_secs(1));
                let dead = match handle.state::<Sidecar>().0.lock().unwrap().as_mut() {
                    Some(c) => matches!(c.try_wait(), Ok(Some(_))),
                    None => false,
                };
                if !dead { continue; }
                eprintln!("duckdock serve exited; restarting");
                let (child, ep) = start();
                *handle.state::<Endpoint>().0.lock().unwrap() = ep;
                *handle.state::<Sidecar>().0.lock().unwrap() = child;
                if let Some(w) = handle.get_webview_window("main") { let _ = w.eval("location.reload()"); }
            });
            Ok(())
        })
        .on_page_load(|webview, payload| {
            // a failed start shows its reason instead of a UI waiting forever
            if payload.event() != PageLoadEvent::Finished { return; }
            if let Some(Err(e)) = webview.try_state::<Endpoint>().map(|s| s.0.lock().unwrap().clone()) {
                let js = format!("document.body.innerHTML='<pre style=\"padding:2em;white-space:pre-wrap\"></pre>';document.body.firstChild.textContent={};", serde_json::to_string(&e).unwrap());
                let _ = webview.eval(js);
            }
        })
        .invoke_handler(tauri::generate_handler![endpoint, notify])
        .build(tauri::generate_context!())
        .expect("tauri build")
        .run(|app, ev| {
            if let RunEvent::Exit = ev {
                if let Some(mut c) = app.state::<Sidecar>().0.lock().unwrap().take() { stop(&mut c); }
            }
        });
}
