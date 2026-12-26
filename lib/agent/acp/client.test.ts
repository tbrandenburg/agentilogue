import { it } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AcpConfigurationError, runAcpPrompt } from "./client";

it("uses configured arguments, API-key handshake, no host capabilities and suppresses load replay", async () => {
  const root = await mkdtemp(join(tmpdir(), "acp-client-"));
  const executable = join(root, "agent");
  const trace = join(root, "trace");
  await writeFile(
    executable,
    `#!${process.execPath}
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const send = value => console.log(JSON.stringify({jsonrpc:'2.0',...value}));
appendFileSync(process.env.TRACE, JSON.stringify({args:process.argv.slice(2)})+'\\n');
createInterface({input:process.stdin}).on('line',line=>{
 const request=JSON.parse(line);
 appendFileSync(process.env.TRACE,JSON.stringify(request)+'\\n');
 let result={};
 if(request.method==='initialize')result={protocolVersion:1,agentCapabilities:{loadSession:true},authMethods:[{id:'openai-api-key',name:'OpenAI API key'},{id:process.env.AUTH_METHOD ?? 'api-key',name:'API key'}]};
 if(request.method==='session/new')result={sessionId:'owned-session'};
 if(request.method==='session/load')send({method:'session/update',params:{sessionId:'owned-session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'historical'}}}});
 if(request.method==='session/prompt'){
  send({method:'session/update',params:{sessionId:'owned-session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'fresh'}}}});
  result={stopReason:'end_turn'};
 }
 if(request.id!==undefined)send({id:request.id,result});
});
`,
    { mode: 0o700 },
  );
  try {
    const updates: string[] = [];
    for (const [args, authMethod] of [
      [[], "api-key"],
      [["acp"], "codex-api-key"],
    ] as const) {
      const result = await runAcpPrompt(
        {
          cwd: root,
          executable,
          args,
          env: { NODE_ENV: "test", TRACE: trace, AUTH_METHOD: authMethod },
          authenticate: true,
          providerSessionId: "owned-session",
        },
        "hello",
        {
          onUpdate: (update) =>
            updates.push(
              update.sessionUpdate === "agent_message_chunk" && update.content.type === "text"
                ? update.content.text
                : "unexpected",
            ),
          onPermission: async () => ({ outcome: { outcome: "cancelled" } }),
          onSession: (session) => assert.equal(session, "owned-session"),
        },
      );
      assert.equal(result, "end_turn");
    }
    assert.deepEqual(updates, ["fresh", "fresh"]);
    const requests = (await readFile(trace, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      requests.filter((request) => request.args).map((request) => request.args),
      [[], ["acp"]],
    );
    assert.deepEqual(
      requests
        .filter((request) => request.method === "initialize")
        .map((request) => request.params.clientCapabilities),
      [
        { session: { configOptions: { boolean: {} } } },
        { session: { configOptions: { boolean: {} } } },
      ],
    );
    assert.deepEqual(
      requests
        .filter((request) => request.method === "authenticate")
        .map((request) => request.params.methodId),
      ["api-key", "codex-api-key"],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("does not prompt when cancellation is accepted during session configuration", async () => {
  const root = await mkdtemp(join(tmpdir(), "acp-config-cancel-"));
  const executable = join(root, "agent");
  const trace = join(root, "trace");
  await writeFile(
    executable,
    `#!${process.execPath}
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const send = value => console.log(JSON.stringify({jsonrpc:'2.0',...value}));
const options = [{id:'model',name:'Model',type:'select',currentValue:'m1',options:[{value:'m1',name:'Model 1'},{value:'m2',name:'Model 2'}]}];
let configRequest;
createInterface({input:process.stdin}).on('line',line=>{
 const request=JSON.parse(line);
 appendFileSync(process.env.TRACE,JSON.stringify(request)+'\\n');
 if(request.method==='initialize')send({id:request.id,result:{protocolVersion:1}});
 if(request.method==='session/new')send({id:request.id,result:{sessionId:'cancel-session',configOptions:options}});
 if(request.method==='session/set_config_option')configRequest=request;
 if(request.method==='session/cancel' && configRequest)send({id:configRequest.id,result:{configOptions:[{...options[0],currentValue:'m2'}]}});
 if(request.method==='session/prompt')send({id:request.id,result:{stopReason:'end_turn'}});
});
`,
    { mode: 0o700 },
  );
  try {
    let cancellation: Promise<void> | undefined;
    const result = await runAcpPrompt(
      {
        cwd: root,
        executable,
        args: [],
        env: { NODE_ENV: "test", TRACE: trace },
        configOptions: { model: "m2" },
      },
      "must not be sent",
      {
        onUpdate: () => undefined,
        onPermission: async () => ({ outcome: { outcome: "cancelled" } }),
        onSession: (_sessionId, cancel) => {
          if (!cancellation) setImmediate(() => (cancellation = cancel()));
        },
      },
    );
    await cancellation;

    assert.equal(result, "cancelled");
    const requests = (await readFile(trace, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { method?: string });
    assert.equal(
      requests.some((request) => request.method === "session/cancel"),
      true,
    );
    assert.equal(
      requests.some((request) => request.method === "session/prompt"),
      false,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("applies only advertised config values and waits for agent confirmation before prompting", async () => {
  const root = await mkdtemp(join(tmpdir(), "acp-config-client-"));
  const executable = join(root, "agent");
  const trace = join(root, "trace");
  await writeFile(
    executable,
    `#!${process.execPath}
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const send = value => console.log(JSON.stringify({jsonrpc:'2.0',...value}));
const options = [{id:'model',name:'Model',category:'model',type:'select',currentValue:'m1',options:[{value:'m1',name:'Model 1'},{value:'m2',name:'Model 2'}]}];
createInterface({input:process.stdin}).on('line',line=>{
 const request=JSON.parse(line);
 appendFileSync(process.env.TRACE,JSON.stringify(request)+'\\n');
 let result={};
 if(request.method==='initialize')result={protocolVersion:1,agentCapabilities:{loadSession:true}};
 if(request.method==='session/new')result={sessionId:'new-session',configOptions:options};
 if(request.method==='session/load')result={configOptions:options};
 if(request.method==='session/set_config_option')result={configOptions:[{...options[0],currentValue:request.params.value}]};
 if(request.method==='session/prompt')result={stopReason:'end_turn'};
 if(request.id!==undefined)send({id:request.id,result});
});
`,
    { mode: 0o700 },
  );
  try {
    let advertised: readonly { id: string; currentValue: string | boolean }[] = [];
    const result = await runAcpPrompt(
      {
        cwd: root,
        executable,
        args: [],
        env: { NODE_ENV: "test", TRACE: trace },
        providerSessionId: "new-session",
        configOptions: { model: "m2" },
      },
      "hello",
      {
        onUpdate: () => undefined,
        onPermission: async () => ({ outcome: { outcome: "cancelled" } }),
        onSession: (_sessionId, _cancel, configOptions) => {
          advertised = configOptions ?? [];
          if (
            configOptions?.some((option) => option.id === "model" && option.currentValue === "m2")
          )
            appendFileSync(trace, JSON.stringify({ stage: "session-confirmed" }) + "\n");
        },
      },
    );
    assert.equal(result, "end_turn");
    assert.equal(advertised[0]?.currentValue, "m2");
    const requests = (await readFile(trace, "utf8"))
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as { method?: string; stage?: string; params?: { value?: string } },
      );
    const configCall = requests.findIndex(
      (request) => request.method === "session/set_config_option",
    );
    const confirmed = requests.findIndex((request) => request.stage === "session-confirmed");
    const prompt = requests.findIndex((request) => request.method === "session/prompt");
    assert.ok(configCall < confirmed);
    assert.ok(confirmed < prompt);
    assert.equal(
      requests.find((request) => request.method === "session/set_config_option")?.params?.value,
      "m2",
    );
    let refreshed = false;
    await assert.rejects(
      runAcpPrompt(
        {
          cwd: root,
          executable,
          args: [],
          env: { NODE_ENV: "test", TRACE: trace },
          providerSessionId: "new-session",
          configOptions: { model: "removed" },
        },
        "this must not be sent",
        {
          onUpdate: () => undefined,
          onPermission: async () => ({ outcome: { outcome: "cancelled" } }),
          onSession: () => {
            refreshed = true;
          },
        },
      ),
      AcpConfigurationError,
    );
    assert.equal(refreshed, true);
    const afterStaleSelection = (await readFile(trace, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { method?: string });
    assert.equal(
      afterStaleSelection.filter((request) => request.method === "session/prompt").length,
      1,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
