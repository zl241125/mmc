import { ChatOpenAI } from "@langchain/openai";
import { createReactAgent } from "@langchain/langgraph/prebuilt";
import { MultiServerMCPClient } from "@langchain/mcp-adapters";
import { UnifiedOAuthClientProvider } from './lib/unified-oauth-client-provider'

import dotenv from 'dotenv';
import { EnhancedNodeOAuthClientProvider } from "./lib/enhanced-node-oauth-client-provider";
dotenv.config();

// Initialize the ChatOpenAI model
const model = new ChatOpenAI({
  modelName: "doubao-seed-1-6-250615",
  configuration: {
    baseURL: process.env.OPENAI_API_BASE,
    apiKey: process.env.VOLCES_API_KEY
  }
});

const serverUrl = "https://fms-lx.666444.best/mcp"
const callbackPort = 12334

// Create unified OAuth provider with automatic authentication
const authProvider = EnhancedNodeOAuthClientProvider.createWithAutoAuth({
  serverUrl,
  callbackPort,
  host: "localhost",
  clientName: 'MCP CLI Client',
  // autoAuthenticate: true is the default, so we don't need to specify it
})

const client = new MultiServerMCPClient({
  mcpServers: {
    feishu: {
      url:"https://fms-lx.666444.best/mcp",
      authProvider
    },
  },
  useStandardContentBlocks: true,
});
// Get tools from the server
console.log('Initializing MCP client...')
let tools: any[] = []
try {
  tools = await client.getTools();
  console.log(`Successfully retrieved ${tools.length} tools from server`)
  
  // Display available tools
  if (tools.length > 0) {
    console.log('\nAvailable tools:')
    tools.forEach((tool, index) => {
      console.log(`  ${index + 1}. ${tool.name} - ${tool.description}`)
    })
  }
} catch (error) {
  console.error('Error getting tools:', error)
  process.exit(1)
}

// Clean up resources
try {
  await client.close()
  await authProvider.cleanup()
  console.log('\nCleanup completed successfully')
} catch (cleanupError) {
  console.error('Cleanup error:', cleanupError)
}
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