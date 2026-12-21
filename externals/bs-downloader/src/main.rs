use bs_downloader::{
    protocol::{self, Command, VERSION},
    runner,
    transfer::CancelToken,
};

#[tokio::main]
async fn main() {
    if std::env::args().any(|arg| arg == "--version") {
        println!(
            "bs-downloader {} protocol {}",
            env!("CARGO_PKG_VERSION"),
            VERSION
        );
        return;
    }
    let cancel = CancelToken::new();
    protocol::cancel_on_output_lost(cancel.clone());
    let mut input = protocol::input(cancel.clone());
    let session = runner::PendingSession::default();
    let result = tokio::select! {
        result = async {
            match input.recv().await {
                Some(Command::Start { version: VERSION, options }) => runner::run(options, &mut input, &cancel, &session).await,
                _ => Err("Unknown"),
            }
        } => result,
        () = cancel.cancelled() => {
            // Alongside the worker shutdown, as the host force-terminates five seconds after a
            // cancel. This branch also runs when the host stopped reading, so the outcome is
            // reported after both and dropped if nobody listens.
            let ((), revocation) = tokio::join!(cancel.wait_for_workers(), session.revoke());
            revocation.report();
            if protocol::output_lost() {
                std::process::exit(1);
            }
            return;
        },
    };
    // Before any error is reported: the host stops this process once it sees one.
    session.revoke().await.report();
    if protocol::output_lost() {
        std::process::exit(1);
    }
    if let Err(code) = result {
        protocol::emit("Error", code, "");
        std::process::exit(1);
    }
}
