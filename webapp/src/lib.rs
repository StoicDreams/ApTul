use crate::prelude::*;

mod image;
mod markdown;
mod pdf;
mod prelude;
mod qr;
mod trace;
mod video;
mod yaml;

/* Define web-worker processes here */

// Enable panic hook for better debugging
#[wasm_bindgen]
pub fn init_panic_hook() {
    console_error_panic_hook::set_once();
}

/// Get UUID generated from JavaScript.
/// example
/// ```javascript,ignore
/// let data = await webui.worker.new_uuid();
/// ```
#[wasm_bindgen]
pub fn new_uuid() -> String {
    get_uuid()
}

/// Get worker data
/// example
/// ```javascript,ignore
/// let data = await webui.worker.get_worker_data('key');
/// ```
#[wasm_bindgen]
pub fn get_worker_data(key: String) -> String {
    get_global_data(key)
}

/// Set worker data
/// example
/// ```javascript,ignore
/// await webui.worker.set_worker_data('key', 'value');
/// ```
#[wasm_bindgen]
pub fn set_worker_data(key: String, value: String) {
    set_global_data(key, value);
}
