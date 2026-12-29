.PHONY: run run-native stop format lint audit test build release publish assistant-ui-upstream-check e2e-heym

PORT ?= 8020

run:
	bun run dev -- --port $(PORT)

run-native:
	@printf 'Codex Native — Preview: http://127.0.0.1:$(PORT)/spikes/codex-mcp-apps?mode=turn\n'
	@if [ -n "$${AGENTILOGUE_SPIKE_CODEX_DIR:-}" ] || [ "$${AGENTILOGUE_SPIKE_CODEX_REAL_TURN:-1}" != 1 ]; then \
		AGENTILOGUE_SPIKE_CODEX_PROFILE= AGENTILOGUE_SPIKE_CODEX_MCP_APPS=1 AGENTILOGUE_SPIKE_CODEX_REAL_TURN="$${AGENTILOGUE_SPIKE_CODEX_REAL_TURN:-0}" bun run dev -- --port $(PORT) --hostname 127.0.0.1; \
	else \
		profile="$${CODEX_HOME:-$$HOME/.codex}"; \
		test -d "$$profile" || { printf 'Codex profile not found: %s\n' "$$profile" >&2; exit 1; }; \
		printf 'Trusted-local preview using %s; guest network isolation is unverified.\n' "$$profile"; \
		AGENTILOGUE_SPIKE_CODEX_MCP_APPS=1 AGENTILOGUE_SPIKE_CODEX_REAL_TURN=1 AGENTILOGUE_SPIKE_CODEX_PROFILE="$$profile" bun run dev -- --port $(PORT) --hostname 127.0.0.1; \
	fi

stop:
	fuser -k $(PORT)/tcp

format:
	bun run format

lint:
	bun run lint

audit:
	bun audit

test:
	bun run test

e2e-heym:
	bun run test:e2e:heym

build:
	bun run build

assistant-ui-upstream-check:
	bun scripts/assistant-ui-drift.ts --upstream

release:
	@case "$(BUMP)" in MAJOR|MINOR|PATCH) ;; *) printf 'Usage: make release BUMP=MAJOR|MINOR|PATCH\n' >&2; exit 2 ;; esac
	@test -z "$$(git status --porcelain)" || { printf 'Release requires a clean working tree.\n' >&2; exit 2; }
	@case "$(BUMP)" in MAJOR) bump=major ;; MINOR) bump=minor ;; PATCH) bump=patch ;; esac; bun pm version "$$bump"
	git push origin HEAD "refs/tags/v$$(bun -e 'console.log(require("./package.json").version)')"
	gh release create "v$$(bun -e 'console.log(require("./package.json").version)')" --verify-tag --generate-notes

publish:
	npm publish
