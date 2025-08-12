import { ChatOpenAI } from "@langchain/openai";
import { createReactAgent } from "@langchain/langgraph/prebuilt";
import { MultiServerMCPClient } from "@langchain/mcp-adapters";
import { UnifiedOAuthClientProvider } from './lib/unified-oauth-client-provider'

import dotenv from 'dotenv';
import { EnhancedNodeOAuthClientProvider } from "./lib/enhanced-node-oauth-client-provider";
dotenv.config();

// Initialize the ChatOpenAI model
const model = new ChatOpenAI({
  // model: "kimi-k2-250711",
  model: "doubao-seed-1-6-250615",
  configuration: {
    baseURL: process.env.OPENAI_API_BASE,
    apiKey: process.env.VOLCES_API_KEY
  },
  verbose: false,
  streaming: true
});

const serverUrl = "https://fms.666444.best/mcp"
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
      url:"https://fms.666444.best/mcp",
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
  // await client.close()
  await authProvider.cleanup()
  console.log('\nCleanup completed successfully')
} catch (cleanupError) {
  console.error('Cleanup error:', cleanupError)
}
// Create the React agent
const agent = createReactAgent({
  llm: model,
  tools
});

// Run the agent with streaming
try {
  console.log('\n🚀 Starting agent execution...\n');
  
  const stream = await agent.stream({
    messages: [{ role: "user", content: "https://gcn8oibd0q4p.feishu.cn/docx/EIS9dq6C6o1udbxJX9xcbxEMndd，写篇日记，保存到这个文档，内容随机" }],
  });
  
  let finalResponse = null;
  
  for await (const chunk of stream) {
    // Print each step of the agent's execution
    if (chunk.agent) {
      const agentMessage = chunk.agent.messages[chunk.agent.messages.length - 1];
      
      if (agentMessage.content) {
        console.log('\n🤖 Agent:', agentMessage.content);
      }
      if (agentMessage.reasoning_content) {
        console.log('\n🤖 Agent is thinking:', agentMessage.reasoning_content);
      }
      
      // Check if agent is making tool calls
      if (agentMessage.additional_kwargs?.tool_calls) {
        console.log('\n📞 Agent is calling tools:');
        for (const toolCall of agentMessage.additional_kwargs.tool_calls) {
          console.log(`   - Tool: ${toolCall.function.name}`);
          console.log(`     Arguments:`, JSON.parse(toolCall.function.arguments));
        }
      }
    }
    
    if (chunk.tools) {
      for (const [key, toolMessages] of Object.entries(chunk.tools)) {
        if (Array.isArray(toolMessages)) {
          for (const message of toolMessages) {
            // Handle tool call messages
            if (message.kwargs?.tool_call_id) {
              const toolCallId = message.kwargs.tool_call_id;
              const toolName = toolCallId.split(':')[0]; // Extract tool name from tool_call_id
              console.log(`\n🔧 Tool called: ${toolName}`);
              console.log(`   Tool Call ID: ${toolCallId}`);
              
              // Parse and display the tool response
              try {
                const content = JSON.parse(message.kwargs.content);
                if (content.code === 0 && content.data) {
                  console.log('   ✅ Tool Response:');
                  console.log(`      Status: Success`);
                  console.log(`      Data:`, JSON.stringify(content.data, null, 6));
                } else {
                  console.log('   ❌ Tool Response:');
                  console.log(`      Error: ${content.msg || 'Unknown error'}`);
                }
              } catch (e) {
                // If content is not JSON, display as is
                console.log('   Tool Response:', message.kwargs.content);
              }
            }
          }
        }
      }
    }
    
    if (chunk.__end__) {
      finalResponse = chunk;
    }
  }
  
  console.log('\n✅ Agent execution completed');
  
  // Display final response
  if (finalResponse && finalResponse.messages) {
    const lastMessage = finalResponse.messages[finalResponse.messages.length - 1];
    console.log('\n📝 Final Answer:');
    console.log('─'.repeat(50));
    console.log(lastMessage.content);
    console.log('─'.repeat(50));
  }
  
} catch (error) {
  console.error("Error during agent execution:", error);
  // Tools throw ToolException for tool-specific errors
  if (error.name === "ToolException") {
    console.error("Tool execution failed:", error.message);
  }
}