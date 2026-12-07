import { PluginViewPage } from "@orbitutor/ui/pages/plugin-view.tsx";

export default async function Page({ params }: { params: Promise<{ pluginId: string; viewId: string }> }) {
	const { pluginId, viewId } = await params;
	return <PluginViewPage pluginId={pluginId} viewId={viewId} />;
}
