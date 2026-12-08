.PHONY: build-TempoMcpFunction

build-TempoMcpFunction:
	./node_modules/.bin/esbuild src/app.ts \
		--bundle \
		--format=cjs \
		--platform=node \
		--target=node22 \
		--minify \
		--sourcemap \
		--outfile=$(ARTIFACTS_DIR)/app.cjs
