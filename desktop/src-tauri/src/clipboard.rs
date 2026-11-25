#[cfg(target_os = "macos")]
mod mac {
    use objc2::{runtime::ProtocolObject, AllocAnyThread};
    use objc2_app_kit::{
        NSPasteboard, NSPasteboardItem, NSPasteboardTypeFileURL, NSPasteboardTypeString,
    };
    use objc2_foundation::{
        ns_string, NSArray, NSData, NSDataBase64DecodingOptions, NSString, NSURL,
    };

    fn marker_type() -> &'static NSString {
        ns_string!("dev.duckdock.draft")
    }

    pub fn kind() -> (Option<String>, Vec<String>, isize) {
        let board = NSPasteboard::generalPasteboard();
        let change = board.changeCount();
        let Some(types) = board.types() else {
            return (None, Vec::new(), change);
        };
        let marker_type = marker_type();
        let marker = if types.containsObject(marker_type) {
            board.stringForType(marker_type).map(|s| s.to_string())
        } else {
            None
        };
        let file_url = unsafe { NSPasteboardTypeFileURL };
        let mut names = Vec::new();
        if types.containsObject(file_url) {
            if let Some(items) = board.pasteboardItems() {
                for item in items.iter() {
                    if let Some(name) = item
                        .stringForType(file_url)
                        .and_then(|s| NSURL::URLWithString(&s))
                        .filter(|url| url.isFileURL())
                        .and_then(|url| url.lastPathComponent())
                    {
                        names.push(name.to_string());
                    }
                }
            }
        }
        if board.changeCount() == change {
            (marker, names, change)
        } else {
            (None, Vec::new(), change)
        }
    }

    pub fn write(text: &str, marker: &str, images: Vec<(String, String)>) -> Result<(), String> {
        let board = NSPasteboard::generalPasteboard();
        let change = board.changeCount();
        let item = NSPasteboardItem::new();
        if !item.setString_forType(&NSString::from_str(text), unsafe { NSPasteboardTypeString })
            || !item.setString_forType(&NSString::from_str(marker), marker_type())
        {
            return Err("cannot prepare clipboard text".into());
        }
        let mut items = vec![ProtocolObject::from_retained(item)];
        for (mime, data) in images {
            let kind = match mime.as_str() {
                "image/png" => ns_string!("public.png"),
                "image/jpeg" => ns_string!("public.jpeg"),
                "image/gif" => ns_string!("com.compuserve.gif"),
                "image/webp" => ns_string!("org.webmproject.webp"),
                _ => return Err(format!("unsupported clipboard image type: {mime}")),
            };
            let data = NSData::initWithBase64EncodedString_options(
                NSData::alloc(),
                &NSString::from_str(&data),
                NSDataBase64DecodingOptions::empty(),
            )
            .ok_or("invalid clipboard image data")?;
            let item = NSPasteboardItem::new();
            if !item.setData_forType(&data, kind) {
                return Err("cannot prepare clipboard image".into());
            }
            items.push(ProtocolObject::from_retained(item));
        }
        if board.changeCount() != change {
            return Ok(());
        }
        board.clearContents();
        board
            .writeObjects(&NSArray::from_retained_slice(&items))
            .then_some(())
            .ok_or_else(|| "cannot write clipboard".into())
    }
}

#[tauri::command]
pub fn clipboard_kind() -> (Option<String>, Vec<String>, isize) {
    #[cfg(target_os = "macos")]
    return mac::kind();
    #[cfg(not(target_os = "macos"))]
    (None, Vec::new(), 0)
}

#[tauri::command]
pub fn clipboard_write(
    text: String,
    marker: String,
    images: Vec<(String, String)>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return mac::write(&text, &marker, images);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (text, marker, images);
        Err("clipboard_write requires macOS".into())
    }
}
