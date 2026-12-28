/**
 * The address of each provider and search service (D-026). A provider's key or token goes
 * only to the addresses of that provider. A test checks this list against the
 * desktop's model catalog. Providers with no entry are not on the phone.
 */
export const PROVIDER_HOSTS: Readonly<Record<string, readonly string[]>> = {
	/** The ChatGPT plan: the sign-in and the replies. */
	chatgpt: ["https://auth.openai.com", "https://api.openai.com"],
	/** Dictation: the token for one run. */
	deepgram: ["https://api.deepgram.com"],
	/** The web search of the research assistant. */
	"search-tavily": ["https://api.tavily.com"],
	"search-brave": ["https://api.search.brave.com"],
	"search-exa": ["https://api.exa.ai"],
	"search-firecrawl": ["https://api.firecrawl.dev"],
	"search-ollama": ["https://ollama.com"],
	"ant-ling": ["https://api.ant-ling.com"],
	anthropic: ["https://api.anthropic.com"],
	baseten: ["https://inference.baseten.co"],
	cerebras: ["https://api.cerebras.ai"],
	deepseek: ["https://api.deepseek.com"],
	fireworks: ["https://api.fireworks.ai"],
	google: ["https://generativelanguage.googleapis.com"],
	groq: ["https://api.groq.com"],
	huggingface: ["https://router.huggingface.co"],
	"kimi-coding": ["https://api.kimi.com"],
	meta: ["https://api.meta.ai"],
	minimax: ["https://api.minimax.io"],
	"minimax-cn": ["https://api.minimaxi.com"],
	mistral: ["https://api.mistral.ai"],
	moonshotai: ["https://api.moonshot.ai"],
	"moonshotai-cn": ["https://api.moonshot.cn"],
	nvidia: ["https://integrate.api.nvidia.com"],
	openai: ["https://api.openai.com"],
	opencode: ["https://opencode.ai"],
	"opencode-go": ["https://opencode.ai"],
	openrouter: ["https://openrouter.ai"],
	"qwen-token-plan": ["https://token-plan.ap-southeast-1.maas.aliyuncs.com"],
	"qwen-token-plan-cn": ["https://token-plan.cn-beijing.maas.aliyuncs.com"],
	"qwen-token-plan-individual": ["https://token-plan.ap-southeast-1.maas.aliyuncs.com"],
	"qwen-token-plan-individual-cn": ["https://token-plan.cn-beijing.maas.aliyuncs.com"],
	radius: ["https://radius.pi.dev"],
	together: ["https://api.together.ai"],
	"vercel-ai-gateway": ["https://ai-gateway.vercel.sh"],
	xai: ["https://api.x.ai"],
	xiaomi: ["https://api.xiaomimimo.com"],
	"xiaomi-token-plan-ams": ["https://token-plan-ams.xiaomimimo.com"],
	"xiaomi-token-plan-cn": ["https://token-plan-cn.xiaomimimo.com"],
	"xiaomi-token-plan-sgp": ["https://token-plan-sgp.xiaomimimo.com"],
	zai: ["https://api.z.ai"],
	"zai-coding-cn": ["https://open.bigmodel.cn"],
};
