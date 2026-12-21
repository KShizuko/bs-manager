import { AnimatePresence, motion } from "framer-motion";
import { useRef } from "react";
import { useClickOutside } from "renderer/hooks/use-click-outside.hook";
import { useObservable } from "renderer/hooks/use-observable.hook";
import { useService } from "renderer/hooks/use-service.hook";
import { LinkOpenerService } from "renderer/services/link-opener.service";

export function BsmIframeView() {
    const linkService = useService(LinkOpenerService);

    const iframeUrl = useObservable(() => linkService.iframeLink$);
    const ref = useRef(null);
    useClickOutside(ref, () => linkService.closeIframe());

    return (
        <AnimatePresence>
            {iframeUrl && (
                <div className="top-0 absolute w-screen h-screen flex content-center items-center justify-center z-[150]">
                    <motion.span className="absolute w-full h-full bg-black top-0 right-0" initial={{ opacity: 0 }} animate={{ opacity: 0.6 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }} />
                    <motion.div ref={ref} className="z-[1] w-[calc(100vw-250px)] h-[calc(100vh-250px)] shadow-black shadow-md rounded-md overflow-hidden bg-black" initial={{ y: "100vh" }} animate={{ y: 0 }} exit={{ y: "100vh" }}>
                        {/* Remote content (the ArcViewer map preview) in the privileged window: it may
                            run its own scripts and keep its own origin (for its storage and API
                            calls), but not navigate the app, open popups, submit forms or download. */}
                        <iframe className="w-full h-full" src={iframeUrl} sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" allowFullScreen/>
                    </motion.div>
                </div>
            )}
        </AnimatePresence>
    );
}
