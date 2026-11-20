// Thin shell: starts the bundled `duckdock serve` (Contents/MacOS/duckdock), hands its endpoint to the
// webview, and stops it on exit. If this process dies (even kill -9) serve sees stdin EOF and exits.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItem, MenuItemKind};
use tauri::{webview::PageLoadEvent, Manager, RunEvent};
use tauri_plugin_notification::NotificationExt;

const STARTUP: Duration = Duration::from_secs(15);
// serve dying again within UP of its start is a crash loop: restarts wait 1, 2, 4, 8, 16 s, and after RETRIES of
// them the window shows why instead of reloading forever.
const UP: Duration = Duration::from_secs(60);
const RETRIES: u32 = 5;

// Ok(serve's endpoint line: {"port","token"}) or why it did not start.
struct Endpoint(Mutex<Result<String, String>>);
struct Sidecar(Mutex<Option<Child>>);

#[tauri::command]
fn endpoint(state: tauri::State<Endpoint>) -> Result<String, String> {
    state.0.lock().unwrap().clone()
}

// UI: invoke("notify", { title, body, id? }) — approval_request / turn_end while unfocused. A click on one with an id
// opens its chat (on_action in setup).
#[tauri::command]
fn notify(app: tauri::AppHandle, title: String, body: String, id: Option<i32>) -> Result<(), String> {
    let n = app.notification().builder().title(title).body(body);
    match id { Some(id) => n.id(id), None => n }.show().map_err(|e| e.to_string())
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
            // The default menu with Check for Updates… after About: the page runs its check (window.ddMenu, main.tsx).
            let menu = Menu::default(app.handle())?;
            if let Some(MenuItemKind::Submenu(m)) = menu.items()?.into_iter().next() {
                m.insert(&MenuItem::with_id(app, "check-update", "Check for Updates…", true, None::<&str>)?, 1)?;
            }
            app.set_menu(menu)?;
            // A click on a notification: the window to the front, then the page opens its chat (window.ddNotify, main.tsx).
            let h = app.handle().clone();
            app.notification().on_action(move |p| {
                if p.action_id() != "tap" { return; }
                let Some(w) = h.get_webview_window("main") else { return };
                let _ = (w.show(), w.unminimize(), w.set_focus());
                if let Some(id) = p.notification().map(|n| n.id()) { let _ = w.eval(format!("window.ddNotify?.({id})")); }
            })?;
            let (child, ep) = start();
            if let Err(e) = &ep { eprintln!("{e}"); }
            app.manage(Endpoint(Mutex::new(ep)));
            app.manage(Sidecar(Mutex::new(child)));
            // serve died under us (crash, kill): start a new one and reload, so the UI fetches the new endpoint (the
            // composer's draft survives in localStorage). On app exit the child is taken out first, so this never
            // restarts during shutdown.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let (mut since, mut quick) = (Instant::now(), 0u32);
                loop {
                    std::thread::sleep(Duration::from_secs(1));
                    let dead = match handle.state::<Sidecar>().0.lock().unwrap().as_mut() {
                        Some(c) => matches!(c.try_wait(), Ok(Some(_))),
                        None => false,
                    };
                    if !dead { continue; }
                    quick = if since.elapsed() < UP { quick + 1 } else { 1 };
                    let give_up = quick > RETRIES;
                    let ep = if give_up {
                        if let Some(mut c) = handle.state::<Sidecar>().0.lock().unwrap().take() { let _ = c.wait(); }
                        Err(format!("duckdock serve keeps exiting ({RETRIES} restarts within {}s each); quit and reopen the app, or run duckdock serve in a terminal to see why", UP.as_secs()))
                    } else {
                        eprintln!("duckdock serve exited; restarting in {}s", 1 << (quick - 1));
                        std::thread::sleep(Duration::from_secs(1 << (quick - 1)));
                        let (child, ep) = start();
                        *handle.state::<Sidecar>().0.lock().unwrap() = child;
                        since = Instant::now();
                        ep
                    };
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
            if payload.event() != PageLoadEvent::Finished { return; }
            // with the unsent draft (src/app/drafts.ts KEY) below it, to copy
            if let Some(Err(e)) = webview.try_state::<Endpoint>().map(|s| s.0.lock().unwrap().clone()) {
                let js = format!("document.body.innerHTML='<pre style=\"padding:2em;white-space:pre-wrap\"></pre><pre style=\"padding:0 2em;white-space:pre-wrap;opacity:.7\"></pre>';document.body.firstChild.textContent={};var d='';try{{d=JSON.parse(localStorage.getItem('duckdock.draft')).text||''}}catch(x){{}}if(d)document.body.lastChild.textContent='Unsent draft:\\n'+d;", serde_json::to_string(&e).unwrap());
                let _ = webview.eval(js);
            }
        })
        .on_menu_event(|app, e| {
            if e.id() == "check-update" {
                if let Some(w) = app.get_webview_window("main") { let _ = w.eval("window.ddMenu?.('check-update')"); }
            }
        })
        .invoke_handler(tauri::generate_handler![endpoint, notify, badge, relaunch])
        .build(tauri::generate_context!())
        .expect("tauri build")
        .run(|app, ev| {
            if let RunEvent::Exit = ev {
                if let Some(mut c) = app.state::<Sidecar>().0.lock().unwrap().take() { stop(&mut c); }
            }
        });
}
