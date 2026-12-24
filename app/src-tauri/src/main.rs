// Hot Swap desktop shell. Thin: every command is a call into `hotswap-core`, so another
// front end (VR, a local HTTP API) can expose the same operations later.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

include!("commands.rs");

/// WebKit holds page rendering near 60 fps by default ("Prefer Page Rendering Updates near
/// 60fps"), even on a 240 Hz display. This turns that feature off for the main window so the
/// board animates at the display's own rate. The Rust binding skips WebKit's feature API,
/// so it's called directly; the symbols are in the libwebkit2gtk Tauri already links.
#[cfg(target_os = "linux")]
mod webkit_refresh {
    use std::ffi::{c_char, c_int, c_void, CStr};

    extern "C" {
        fn webkit_web_view_get_settings(view: *mut c_void) -> *mut c_void;
        fn webkit_settings_get_all_features() -> *mut c_void;
        fn webkit_feature_list_get_length(list: *mut c_void) -> usize;
        fn webkit_feature_list_get(list: *mut c_void, index: usize) -> *mut c_void;
        fn webkit_feature_list_unref(list: *mut c_void);
        fn webkit_feature_get_identifier(feature: *mut c_void) -> *const c_char;
        fn webkit_settings_set_feature_enabled(settings: *mut c_void, feature: *mut c_void, enabled: c_int);
    }

    const NEAR_60: &str = "PreferPageRenderingUpdatesNear60FPS";

    /// Returns true if the feature was found and switched off.
    ///
    /// # Safety
    /// `view` must be a live `WebKitWebView*`.
    pub unsafe fn uncap(view: *mut c_void) -> bool {
        let settings = webkit_web_view_get_settings(view);
        let list = webkit_settings_get_all_features();
        if settings.is_null() || list.is_null() {
            return false;
        }
        let mut found = false;
        for i in 0..webkit_feature_list_get_length(list) {
            let feature = webkit_feature_list_get(list, i);
            let id = webkit_feature_get_identifier(feature);
            if !id.is_null() && CStr::from_ptr(id).to_bytes() == NEAR_60.as_bytes() {
                webkit_settings_set_feature_enabled(settings, feature, 0);
                found = true;
                break;
            }
        }
        webkit_feature_list_unref(list);
        found
    }
}

fn main() {
    hotswap_core::cli::run_if_command();
    hotswap_core::deps::fix_path(&home());
    let store = Store::open(&default_data_dir()).expect("could not open the Hot Swap data dir");
    let settings_root = store.state.settings.projects_root.clone();
    let root = hotswap_core::resolve_root(settings_root.as_deref());
    hotswap_core::irc::spawn(store.dir());
    hotswap_core::limits::spawn_watchdog(store.dir().to_path_buf(), root.clone(), home());
    hotswap_core::unstick::spawn_declutter(store.dir().to_path_buf(), root.clone());
    tauri::Builder::default()
        .manage(App { store: Mutex::new(store), root, terms: Mutex::default() })
        .setup(|app| {
            #[cfg(target_os = "linux")]
            {
                use tauri::Manager;
                use webkit2gtk::glib::object::ObjectType;
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.with_webview(|wv| {
                        let view = wv.inner().as_ptr() as *mut std::ffi::c_void;
                        // SAFETY: the pointer comes from Tauri's live webview, on its main thread.
                        let ok = unsafe { webkit_refresh::uncap(view) };
                        if !ok {
                            eprintln!("hotswap: WebKit's 60 fps preference not found; animation stays near 60 fps");
                        }
                    });
                }
            }
            #[cfg(not(target_os = "linux"))]
            let _ = app;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_board,
            docs_list,
            docs_read,
            docs_save,
            docs_search,
            project_detail,
            set_owner_done,
            set_owner_status,
            add_owner_todo,
            set_owner_title,
            remove_owner_todo,
            diagrams,
            save_diagram,
            remove_diagram,
            set_next_step,
            set_hidden,
            check_root,
            browse_dir,
            add_project,
            remove_project_link,
            set_project_settings,
            set_project_logo,
            project_logo,
            logo_candidates,
            logo_file_preview,
            logo_generate,
            logo_jobs,
            set_group_layout,
            move_project,
            shell_pane,
            item_review,
            review_diff,
            adopt_pane,
            create_project,
            ensure_sandbox,
            set_external,
            set_group,
            set_color,
            open_folder,
            save_layout,
            get_console,
            get_item_prefs,
            get_links,
            link_items,
            set_item_pref,
            set_console,
            set_item_status,
            add_item,
            set_item_attribution,
            move_item,
            remove_item,
            start_side,
            dismiss_side_run,
            start_supervisor,
            supervisor_status,
            supervisor_workspace,
            set_item_title,
            review_item,
            return_review,
            set_active_phase,
            edit_phase,
            term_open,
            term_write,
            term_resize,
            term_pan,
            term_close,
            undo_accept,
            reorder_item,
            get_settings,
            set_settings,
            set_model_excluded,
            get_sessions,
            send_message,
            get_questions,
            start_run,
            get_review,
            get_base,
            get_squad,
            squad_say,
            squad_decide,
            skill_status,
            agent_models,
            set_subq_key,
            test_subq,
            ollama_ready,
            test_ollama,
            check_deps,
            save_pasted_image,
            attachments,
            attach_upload,
            attach_from_host,
            browse_files,
            attachment_preview,
            attachment_text,
            attachment_move,
            attachment_remove,
            install_skill,
            decide_run,
            answer_question,
            inbox_hook_installed,
            integrations_status,
            mcp_overview,
            mcp_add,
            mcp_test,
            mcp_copy,
            mcp_remove,
            mcp_login,
            mcp_project,
            mcp_set_project,
            install_statusline,
            install_hook,
            get_usage,
            limit_guard,
            unstick,
            declutter_auto,
            set_declutter_auto,
            set_limit_guard,
            limit_resume_now,
            capture_pane,
            chat_history,
            take_queue_order,
            close_pane,
            focus_pane,
            add_history
        ])
        .run(tauri::generate_context!())
        .expect("error while running Hot Swap");
}
