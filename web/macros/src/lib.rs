//! `#[command]`: the web server's stand-in for `#[tauri::command]`.
//!
//! It leaves the function as written and adds `__hs_cmd_<name>(app, req)`, which takes the
//! arguments from the request's JSON by the same names Tauri uses (camelCase), calls the function
//! (sync ones on a blocking thread, as Tauri keeps them off its event loop) and turns the result
//! into JSON. The wrapper is registered with `inventory`, so every command in `commands.rs` is
//! served without a list to keep in step.
//!
//! Arguments by type: `State<..>` is the app, `Channel` the request's stream (a WebSocket),
//! `Request` the raw body and headers, and anything else is read from the JSON.
use proc_macro::TokenStream;
use quote::{format_ident, quote};
use syn::{parse_macro_input, FnArg, ItemFn, Pat, ReturnType, Type};

#[proc_macro_attribute]
pub fn command(_attr: TokenStream, item: TokenStream) -> TokenStream {
    let f = parse_macro_input!(item as ItemFn);
    let name = &f.sig.ident;
    let name_str = name.to_string();
    let wrapper = format_ident!("__hs_cmd_{}", name);

    let mut lets = Vec::new();
    let mut idents = Vec::new();
    for (i, arg) in f.sig.inputs.iter().enumerate() {
        let FnArg::Typed(pt) = arg else {
            return syn::Error::new_spanned(arg, "commands can't take self").to_compile_error().into();
        };
        let var = format_ident!("__a{}", i);
        let key = match &*pt.pat {
            Pat::Ident(p) => camel(&p.ident.to_string()),
            other => return syn::Error::new_spanned(other, "command arguments must be plain names").to_compile_error().into(),
        };
        let ty = &pt.ty;
        let value = match last_segment(ty).as_deref() {
            Some("State") => quote!(crate::tauri::State(app)),
            Some("Channel") => quote!(req.channel()?),
            Some("Request") => quote!(req.request()),
            _ => quote!(req.arg::<#ty>(#key)?),
        };
        lets.push(quote!(let #var = #value;));
        idents.push(var);
    }

    let is_result = match &f.sig.output {
        ReturnType::Default => false,
        ReturnType::Type(_, ty) => matches!(last_segment(ty).as_deref(), Some("Res" | "Result")),
    };
    let reply = if is_result { quote!(crate::web::from_result) } else { quote!(crate::web::from_value) };

    let call = if f.sig.asyncness.is_some() {
        quote!(#reply(#name(#(#idents),*).await))
    } else {
        quote!(crate::web::blocking(move || #reply(#name(#(#idents),*))).await)
    };

    quote! {
        #f

        #[doc(hidden)]
        #[allow(non_snake_case, clippy::redundant_closure_call)]
        fn #wrapper(app: &'static crate::App, req: crate::web::Req) -> crate::web::Fut {
            ::std::boxed::Box::pin(async move {
                #(#lets)*
                #call
            })
        }

        ::inventory::submit! { crate::web::Cmd { name: #name_str, call: #wrapper } }
    }
    .into()
}

fn last_segment(ty: &Type) -> Option<String> {
    match ty {
        Type::Path(p) => p.path.segments.last().map(|s| s.ident.to_string()),
        Type::Reference(r) => last_segment(&r.elem),
        _ => None,
    }
}

/// `session_id` → `sessionId`, as Tauri names arguments for JavaScript.
fn camel(s: &str) -> String {
    let mut out = String::new();
    let mut up = false;
    for c in s.trim_start_matches('_').chars() {
        if c == '_' {
            up = true;
        } else if up {
            out.extend(c.to_uppercase());
            up = false;
        } else {
            out.push(c);
        }
    }
    out
}
