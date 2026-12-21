import { useState } from "react";
import { MapsPlaylistsPanel } from "renderer/components/maps-playlists-panel/maps-playlists-panel.component";
import { ModelsPanel } from "renderer/components/models-management/models-panel.component";
import { TabNavBar } from "renderer/components/shared/tab-nav-bar.component";
import { Slideshow } from "renderer/components/slideshow/slideshow.component";
import { isFrameFeatureEnabled } from "shared/frame-features";

// The page's tabs, each shown only if the Frame build has its feature (shared/frame-features.ts)
const enabledTabs = () => (["maps", "models"] as const).filter(feature => isFrameFeatureEnabled(feature));

/** Without any of its tabs, the page and its nav bar item are hidden. */
export function showSharedContentsPage(): boolean {
    return enabledTabs().length > 0;
}

export function SharedContentsPage() {
    const [tabIndex, setTabIndex] = useState(0);
    const tabs = enabledTabs();

    return (
        <div className="relative flex items-center flex-col w-full h-full text-gray-200 backdrop-blur-lg">
            <Slideshow className="absolute w-full h-full top-0" />
            <TabNavBar className="my-4" tabIndex={tabIndex} tabsText={tabs.map(tab => `misc.${tab}`)} onTabChange={setTabIndex} />
            <div className="w-full min-h-0 grow flex transition-transform duration-300" style={{ transform: `translate(${-(tabIndex * 100)}%, 0)` }}>
                {tabs.includes("maps") && (
                    <div className="w-full shrink-0 px-3 pb-3 flex flex-col items-center">
                        <MapsPlaylistsPanel isActive={tabIndex === tabs.indexOf("maps")} />
                    </div>
                )}
                {tabs.includes("models") && (
                    <div className="w-full shrink-0 px-3 pb-3 flex flex-col items-center">
                        <ModelsPanel isActive={tabIndex === tabs.indexOf("models")} />
                    </div>
                )}
            </div>
        </div>
    );
}
