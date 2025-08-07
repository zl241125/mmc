import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ChatOpenAI } from "@langchain/openai";
import { createReactAgent } from "@langchain/langgraph/prebuilt";
import { loadMcpTools, MultiServerMCPClient } from "@langchain/mcp-adapters";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { NodeOAuthClientProvider } from './lib/node-oauth-client-provider'

import dotenv from 'dotenv';
dotenv.config();

// Initialize the ChatOpenAI model
const model = new ChatOpenAI({
  modelName: "doubao-seed-1-6-250615",
  configuration: {
    baseURL: process.env.OPENAI_API_BASE,
    apiKey: process.env.VOLCES_API_KEY
  }
});

// Automatically starts and connects to a MCP reference server
// const transport = new StdioClientTransport({
//   command: "npx",
//   args: ["-y", "mcp-remote","http://localhost:8788/mcp"],
// });

import { connectToRemoteServer, getServerUrlHash } from "./lib/utils";
import { EventEmitter } from "events";
import { createLazyAuthCoordinator } from './lib/coordination'

const serverUrl = "http://localhost:8788/mcp"
const callbackPort = 12334

// Set up event emitter for auth flow
const events = new EventEmitter()

// Get the server URL hash for lockfile operations
const serverUrlHash = getServerUrlHash(serverUrl)

// Set server hash globally for debug logging
global.currentServerUrlHash = serverUrlHash

// Create OAuth provider instance
const authProvider = new NodeOAuthClientProvider({
  serverUrl,
  callbackPort,
  host: "localhost",
  clientName: 'MCP CLI Proxy'
})
// Create a lazy auth coordinator
const authCoordinator = createLazyAuthCoordinator(serverUrlHash, callbackPort, events)
// Define an auth initializer function
const authInitializer = async () => {
  const authState = await authCoordinator.initializeAuth()

  // Store server in outer scope for cleanup

  // If auth was completed by another instance, just log that we'll use the auth from disk
  if (authState.skipBrowserAuth) {
    console.log('Authentication was completed by another instance - will use tokens from disk')
    // TODO: remove, the callback is happening before the tokens are exchanged
    //  so we're slightly too early
    await new Promise((res) => setTimeout(res, 1_000))
  }

  return {
    waitForAuthCode: authState.waitForAuthCode,
    skipBrowserAuth: authState.skipBrowserAuth,
  }
}
// Connect to remote server with lazy authentication
const remoteTransport = await connectToRemoteServer(null, serverUrl, authProvider, {}, authInitializer, "http-first")
await remoteTransport.close()

const client = new MultiServerMCPClient({
  mcpServers: {
    feishu: {
      url:"http://localhost:8788/mcp",
      authProvider
    },
  },
  useStandardContentBlocks: true,
});
let tools: any[] = []
try {
  tools = await client.getTools();
} catch (error) {
  
}
console.log(tools.length)
// // Create the React agent
// const agent = createReactAgent({
//   llm: model,
//   tools
// });

// // Run the agent
// try {
//   const mathResponse = await agent.invoke({
//     messages: [{ role: "user", content: "我的飞书用户名是什么?" }],
//   });
//   console.log(mathResponse);
// } catch (error) {
//   console.error("Error during agent execution:", error);
//   // Tools throw ToolException for tool-specific errors
//   if (error.name === "ToolException") {
//     console.error("Tool execution failed:", error.message);
//   }
// }