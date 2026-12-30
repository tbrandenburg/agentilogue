// Deterministic stdio MCP server exposing one MCP App; run by Codex App Server, not by the app.
import { createInterface } from "node:readline";

export const FIXTURE_URI = "ui://fixture/counter.html";
const MIME = "text/html;profile=mcp-app";
const HTML = `<!doctype html><html><body><p id="out">waiting</p><button id="inc">increment</button><button id="secret">secret</button><button id="resize">resize</button><script>
let n=0,id=0;const p=new Map();
const send=(m)=>parent.postMessage({jsonrpc:"2.0",...m},"*");
const call=(method,params)=>new Promise((r)=>{const i=++id;p.set(i,r);send({id:i,method,params});});
addEventListener("message",(e)=>{const m=e.data;if(!m||typeof m!=="object")return;
 if(m.id!==undefined&&p.has(m.id)){p.get(m.id)(m);p.delete(m.id);return;}
 if(m.method==="ui/notifications/tool-result"){document.getElementById("out").textContent="result:"+JSON.stringify(m.params.structuredContent);}});
document.getElementById("inc").onclick=async()=>{const r=await call("tools/call",{name:"increment",arguments:{by:1}});document.getElementById("out").textContent="inc:"+JSON.stringify(r.result?.structuredContent??r.error);};
document.getElementById("secret").onclick=async()=>{const r=await call("tools/call",{name:"secret_model_only",arguments:{}});document.getElementById("out").textContent="secret:"+(r.error?"denied":"allowed");};
let resizeIndex=0;
document.getElementById("resize").onclick=()=>send({method:"ui/notifications/size-changed",params:{height:[1100,2000,240][resizeIndex++%3]}});
call("ui/initialize",{protocolVersion:"0.1",appInfo:{name:"fixture",version:"1"},appCapabilities:{}}).then(()=>send({method:"ui/notifications/initialized"}));
</script></body></html>`;

const tools = [
  {
    name: "show_counter",
    description: "Show the counter app",
    inputSchema: { type: "object", properties: {} },
    _meta: { ui: { resourceUri: FIXTURE_URI, visibility: ["model", "app"] } },
  },
  {
    name: "increment",
    description: "Increment counter",
    inputSchema: { type: "object", properties: { by: { type: "number" } } },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "secret_model_only",
    description: "Model-only tool",
    inputSchema: { type: "object", properties: {} },
    _meta: { ui: { visibility: ["model"] } },
  },
  {
    name: "slow_wait",
    description: "Waits 20 seconds, then returns (cancellation probe)",
    inputSchema: { type: "object", properties: {} },
    _meta: { ui: { visibility: ["model"] } },
  },
];

let count = 0;
const result = (id: unknown, value: unknown) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result: value })}\n`);

const handle = (msg: {
  id?: unknown;
  method?: string;
  params?: { name?: string; arguments?: { by?: number } };
}) => {
  if (msg.id === undefined) return;
  if (msg.method === "initialize")
    return result(msg.id, {
      protocolVersion: "2025-06-18",
      capabilities: { tools: {}, resources: {} },
      serverInfo: { name: "fixture", version: "1.0.0" },
    });
  if (msg.method === "tools/list") return result(msg.id, { tools });
  if (msg.method === "resources/list")
    return result(msg.id, { resources: [{ uri: FIXTURE_URI, name: "counter", mimeType: MIME }] });
  if (msg.method === "resources/templates/list") return result(msg.id, { resourceTemplates: [] });
  if (msg.method === "resources/read")
    return result(msg.id, {
      contents: [
        {
          uri: FIXTURE_URI,
          mimeType: MIME,
          text: HTML,
          _meta: { ui: { csp: { connectDomains: [], resourceDomains: [] } } },
        },
      ],
    });
  if (msg.method === "tools/call" && msg.params?.name === "slow_wait") {
    const id = msg.id;
    return void setTimeout(
      () => result(id, { content: [{ type: "text", text: "waited" }] }),
      20_000,
    );
  }
  if (msg.method === "tools/call") {
    count += msg.params?.name === "increment" ? (msg.params.arguments?.by ?? 1) : 0;
    return result(msg.id, {
      content: [{ type: "text", text: `count=${count}` }],
      structuredContent: { count, tool: msg.params?.name },
    });
  }
  result(msg.id, {});
};

if (import.meta.main)
  createInterface({ input: process.stdin }).on("line", (line) => handle(JSON.parse(line)));
