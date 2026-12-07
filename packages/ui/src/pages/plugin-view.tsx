import { PluginViewScreen } from "#ui/components/plugin-view.tsx";

/** A plugin's full-page view, addressed by plugin and view id. */
export function PluginViewPage({ pluginId, viewId }: { pluginId: string; viewId: string }) {
	return <PluginViewScreen pluginId={pluginId} viewId={viewId} />;
}
