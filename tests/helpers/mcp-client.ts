// An MCP client connected to a server in-process, over a linked in-memory transport. No network, no Discord.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";

export async function connectClient(server: Server, name = "test-client"): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name, version: "0.0.0" });
  await client.connect(clientTransport);
  return client;
}
