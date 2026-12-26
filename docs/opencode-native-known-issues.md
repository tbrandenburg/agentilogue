# opencode · Native: support and known issues

**Supported for trusted-local use (opt-in):** one trusted user on one machine, with the app and existing opencode background service both local. The app process must run as the same OS user as the service. The browser uses a same-origin app proxy; service credentials remain server-side. The proxy checks the configured app origin on writes but is not app-user authentication. Keep the app loopback-only. Remote/LAN/shared/public hosting, multiple users, project ACLs, and filesystem sandboxing are unsupported. Tools retain the user's native opencode permissions and filesystem authority.

| Limitation                                                                  | Safe behavior / boundary                                                                                                                                                                                                                                                                             |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime is pinned to one service generation                                 | `@opencode/client@2.6.7` is tested against opencode 2.6.7. Retest both sides before upgrading.                                                                                                                                                                                                       |
| Session mapping is tab-local `sessionStorage`                               | Native session history belongs to opencode; clearing browser storage can lose agentilogue's mapping.                                                                                                                                                                                                 |
| Model and agent choices lock after the first message or session restoration | Start a new chat to change them. Default delegates to native agent/session/server behavior.                                                                                                                                                                                                          |
| Text-only prompts in this runtime                                           | Non-text composer content is rejected with a visible error; it is not silently discarded.                                                                                                                                                                                                            |
| Outage recovery remains unverified                                          | V2 permission denial, suppression of a late approval after Stop, active-run reload, and Stop during a live disposable shell tool passed against 2.6.7. Recovery after the existing opencode service becomes unavailable was not tested because the acceptance run must not stop that shared service. |
| Same-user cross-project visibility                                          | No project ACL or filesystem sandbox. [#33 remains NO-GO for strict isolation](https://github.com/tbrandenburg/agentilogue/issues/33).                                                                                                                                                               |
| No automatic resend                                                         | After a disconnect or interruption inspect native history and partial work before retrying; retries can repeat side effects.                                                                                                                                                                         |

## Recovery and emergency disable

If the native session cannot be restored, reload and inspect the server-side session and partial work before retrying. Do not widen listener/origin settings to work around a failed connection. Unset `OPENCODE_NATIVE_ENABLED` or set it to `0`, then restart the app to disable the native option. AI SDK and opencode ACP remain separate supported lanes.

## Current verification

Verified **2026-12-26** with a production Next.js build and Playwright against the existing opencode background service, version **2.6.7**, using **`openai/gpt-6-luna`**. The proof confirmed a real text reply and model selection, a rejected shell permission with no file created, late-approval suppression after Stop, active-run restoration after reload, and interruption of a live shell command whose only possible write target was inside a disposable `/tmp` directory. Browser requests used the same-origin proxy, never the opencode origin, and carried no service Authorization header. No second opencode service was started. Outage recovery remains untested because stopping the shared service is out of scope.

Reproduce from a built checkout while the user's background service is running and discoverable:

```bash
node tests/native-v2-live-proof.mjs
```

The script starts only a temporary agentilogue app process on a free loopback port and stops that process afterward. It does not start or stop opencode. See the historical [#34 evidence](/docs/spikes/2026-10-opencode-local-boundary-issue-34.md), [#37 recovery investigation](/docs/spikes/issue-37-native-recovery.md), and [#38 selection proof](/docs/spikes/issue-38-native-selection.md) for the retired adapter generation; those results are not current v2 outage-recovery evidence.
