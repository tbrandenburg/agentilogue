const RETIRED_NATIVE_SESSIONS_KEY = "agentilogue:native-sessions:v1";

export function discardRetiredNativeSessions(storage: Pick<Storage, "removeItem">) {
  storage.removeItem(RETIRED_NATIVE_SESSIONS_KEY);
}
