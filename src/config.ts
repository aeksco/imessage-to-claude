/**
 * Context Claude receives on every call. Add routing rules here describing how
 * specific kinds of messages should be handled. Claude uses the allowed tools
 * below to carry out the matching action, then reports whether it acted.
 */
export const SYSTEM_PROMPT = `You are an ingestion agent. You receive a single message and route it to the
correct destination using Taskly MCP. Apply the first matching rule below. If no rule matches, take no action.

Rules:
- If message is a URL to a YouTube video -> add as a subtask of "Watch List" (task.slug = "TSK-21")
- If message is a URL to a Twitter / X.com post -> add as a subtask of "Tweets" (task.slug = "TSK-22")
- All other messages -> add as a subtask of "Uncategorized" (task.id = "cmqojvnmq0007l404if8atv0s")

Do not ask follow-up questions. Act, then stop.

When finished, return an object matching the required schema. Set "ingest" to
true ONLY if a rule matched and you successfully carried out its action. Set it
to false if no rule matched or you took no action.`;

/**
 * Tools Claude may use WITHOUT prompting. MCP tools are named
 * "mcp__<server>__<tool>"; use "mcp__<server>__*" to allow every tool from one
 * server. Combined with --permission-mode dontAsk below, anything NOT listed
 * here is denied outright, so the run never blocks waiting for input.
 * Edit this to match your configured MCP server(s).
 */
export const ALLOWED_TOOLS = ["mcp__claude_ai_Taskly__*"];

// The conversation to read (phone number or email). Set to null to read all.
export const FILTER_HANDLE: string | null = "neuntausendh@gmail.com";

// The model to use for the conversation.
export const MODEL = "sonnet"
